"""Client INDI minimal (protocole XML sur TCP 7624), asyncio, sans dépendance native.

On ne parle qu'aux drivers CCD : définitions/mises à jour de propriétés, envoi de
new*Vector, réception des BLOBs. Pas de logique d'astronomie ici.
"""

import asyncio
import base64
import logging
import xml.etree.ElementTree as ET
from dataclasses import dataclass, field
from xml.sax.saxutils import escape, quoteattr

log = logging.getLogger("airberry.indi")

DEF_TYPES = {
    "defNumberVector": "number",
    "defSwitchVector": "switch",
    "defTextVector": "text",
    "defLightVector": "light",
    "defBLOBVector": "blob",
}
SET_TYPES = {
    "setNumberVector": "number",
    "setSwitchVector": "switch",
    "setTextVector": "text",
    "setLightVector": "light",
    "setBLOBVector": "blob",
}


@dataclass
class Property:
    device: str
    name: str
    ptype: str
    label: str = ""
    state: str = "Idle"
    perm: str = "rw"
    elements: dict = field(default_factory=dict)   # nom élément -> valeur
    labels: dict = field(default_factory=dict)     # nom élément -> label lisible

    def to_json(self):
        return {
            "device": self.device,
            "name": self.name,
            "type": self.ptype,
            "label": self.label,
            "state": self.state,
            "perm": self.perm,
            "elements": self.elements,
            "labels": self.labels,
        }


@dataclass
class Blob:
    device: str
    prop: str
    element: str
    fmt: str        # ex. ".fits", ".jpeg", ".cr2"
    data: bytes


class INDIClient:
    """Connexion persistante à un indiserver, avec reconnexion automatique."""

    def __init__(self, host: str = "localhost", port: int = 7624):
        self.host = host
        self.port = port
        self.properties: dict[tuple[str, str], Property] = {}
        self.connected = False
        self._writer: asyncio.StreamWriter | None = None
        self._task: asyncio.Task | None = None
        self._update_callbacks = []
        self._blob_callbacks = []
        self._connection_callbacks = []
        self._stopping = False

    # ---- cycle de vie -------------------------------------------------

    async def start(self):
        self._stopping = False
        self._task = asyncio.create_task(self._run(), name="indi-client")

    async def stop(self):
        self._stopping = True
        if self._task:
            self._task.cancel()
            try:
                await self._task
            except asyncio.CancelledError:
                pass
        await self._close_writer()

    async def _close_writer(self):
        if self._writer:
            try:
                self._writer.close()
                await self._writer.wait_closed()
            except Exception:
                pass
            self._writer = None

    async def _run(self):
        while not self._stopping:
            try:
                await self._session()
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                log.warning("session INDI terminée: %s", exc)
            self._set_connected(False)
            self.properties.clear()
            await asyncio.sleep(3)

    async def _session(self):
        reader, writer = await asyncio.open_connection(self.host, self.port)
        self._writer = writer
        self._set_connected(True)
        log.info("connecté à indiserver %s:%d", self.host, self.port)
        await self._send('<getProperties version="1.7"/>')

        # Le flux INDI est une suite d'éléments racine ; on injecte une racine
        # fictive pour que le parser accepte le flux.
        parser = ET.XMLPullParser(events=("start", "end"))
        parser.feed("<indistream>")
        depth = 0
        while True:
            chunk = await reader.read(65536)
            if not chunk:
                raise ConnectionError("connexion INDI fermée par le serveur")
            parser.feed(chunk)
            for event, elem in parser.read_events():
                if event == "start":
                    depth += 1
                else:
                    depth -= 1
                    if depth == 1:
                        try:
                            self._handle(elem)
                        except Exception:
                            log.exception("erreur de traitement d'un message INDI")
                        elem.clear()

    def _set_connected(self, value: bool):
        if value == self.connected:
            return
        self.connected = value
        for cb in self._connection_callbacks:
            self._fire(cb, value)

    # ---- traitement des messages entrants ------------------------------

    def _handle(self, elem: ET.Element):
        tag = elem.tag
        device = elem.get("device", "")
        name = elem.get("name", "")

        if tag in DEF_TYPES:
            prop = Property(
                device=device,
                name=name,
                ptype=DEF_TYPES[tag],
                label=elem.get("label", name),
                state=elem.get("state", "Idle"),
                perm=elem.get("perm", "rw"),
            )
            for child in elem:
                ename = child.get("name")
                if ename is None:
                    continue
                prop.labels[ename] = child.get("label", ename)
                prop.elements[ename] = self._parse_value(prop.ptype, child)
            self.properties[(device, name)] = prop
            self._notify(prop)

        elif tag in SET_TYPES:
            prop = self.properties.get((device, name))
            if prop is None:
                return
            if elem.get("state"):
                prop.state = elem.get("state")
            for child in elem:
                ename = child.get("name")
                if ename is None:
                    continue
                if prop.ptype == "blob" and child.tag == "oneBLOB":
                    self._handle_blob(device, name, child)
                else:
                    prop.elements[ename] = self._parse_value(prop.ptype, child)
            self._notify(prop)

        elif tag == "delProperty":
            if name:
                self.properties.pop((device, name), None)
            else:
                for key in [k for k in self.properties if k[0] == device]:
                    self.properties.pop(key, None)

        elif tag == "message":
            log.debug("INDI %s: %s", device, elem.get("message", ""))

    @staticmethod
    def _parse_value(ptype: str, child: ET.Element):
        text = (child.text or "").strip()
        if ptype == "number":
            try:
                return float(text)
            except ValueError:
                return 0.0
        return text

    def _handle_blob(self, device: str, prop: str, child: ET.Element):
        raw = (child.text or "").strip()
        if not raw:
            return
        data = base64.b64decode(raw)
        blob = Blob(
            device=device,
            prop=prop,
            element=child.get("name", ""),
            fmt=child.get("format", ""),
            data=data,
        )
        log.info("BLOB reçu: %s/%s %s (%d octets)", device, prop, blob.fmt, len(data))
        for cb in self._blob_callbacks:
            self._fire(cb, blob)

    def _notify(self, prop: Property):
        for cb in self._update_callbacks:
            self._fire(cb, prop)

    @staticmethod
    def _fire(cb, *args):
        result = cb(*args)
        if asyncio.iscoroutine(result):
            asyncio.create_task(result)

    # ---- API publique ---------------------------------------------------

    def on_update(self, cb):
        self._update_callbacks.append(cb)

    def on_blob(self, cb):
        self._blob_callbacks.append(cb)

    def on_connection(self, cb):
        self._connection_callbacks.append(cb)

    def get(self, device: str, name: str) -> Property | None:
        return self.properties.get((device, name))

    def devices(self) -> list[str]:
        seen = []
        for dev, _ in self.properties:
            if dev not in seen:
                seen.append(dev)
        return seen

    def ccd_devices(self) -> list[str]:
        """Caméras = bit CCD (2) dans DRIVER_INFO.DRIVER_INTERFACE.

        (CCD_EXPOSURE n'existe qu'après connexion au driver, DRIVER_INFO dès
        le démarrage — c'est donc lui qui fait foi.)
        """
        result = []
        for dev in self.devices():
            info = self.get(dev, "DRIVER_INFO")
            if info is not None:
                try:
                    iface = int(float(info.elements.get("DRIVER_INTERFACE", 0)))
                except (TypeError, ValueError):
                    iface = 0
                if iface & 2:
                    result.append(dev)
                    continue
            if (dev, "CCD_EXPOSURE") in self.properties:
                result.append(dev)
        return result

    def telescope_devices(self) -> list[str]:
        """Montures = bit TELESCOPE (1) dans DRIVER_INFO.DRIVER_INTERFACE."""
        result = []
        for dev in self.devices():
            info = self.get(dev, "DRIVER_INFO")
            if info is not None:
                try:
                    iface = int(float(info.elements.get("DRIVER_INTERFACE", 0)))
                except (TypeError, ValueError):
                    iface = 0
                if iface & 1:
                    result.append(dev)
                    continue
            if (dev, "TELESCOPE_MOTION_NS") in self.properties:
                result.append(dev)
        return result

    def filterwheel_devices(self) -> list[str]:
        """Roues à filtres = bit FILTER (16) dans DRIVER_INFO.DRIVER_INTERFACE."""
        result = []
        for dev in self.devices():
            info = self.get(dev, "DRIVER_INFO")
            if info is not None:
                try:
                    iface = int(float(info.elements.get("DRIVER_INTERFACE", 0)))
                except (TypeError, ValueError):
                    iface = 0
                if iface & 16:
                    result.append(dev)
                    continue
            if (dev, "FILTER_SLOT") in self.properties:
                result.append(dev)
        return result

    async def _send(self, payload: str):
        if not self._writer:
            raise ConnectionError("pas de connexion INDI active")
        self._writer.write(payload.encode())
        await self._writer.drain()

    async def enable_blob(self, device: str):
        await self._send(f"<enableBLOB device={quoteattr(device)}>Also</enableBLOB>")

    async def set_number(self, device: str, name: str, values: dict):
        items = "".join(
            f"<oneNumber name={quoteattr(k)}>{float(v):.10g}</oneNumber>"
            for k, v in values.items()
        )
        await self._send(
            f"<newNumberVector device={quoteattr(device)} name={quoteattr(name)}>{items}</newNumberVector>"
        )

    async def set_switch(self, device: str, name: str, values: dict):
        """values: {élément: 'On'|'Off'}"""
        items = "".join(
            f"<oneSwitch name={quoteattr(k)}>{v}</oneSwitch>" for k, v in values.items()
        )
        await self._send(
            f"<newSwitchVector device={quoteattr(device)} name={quoteattr(name)}>{items}</newSwitchVector>"
        )

    async def set_text(self, device: str, name: str, values: dict):
        items = "".join(
            f"<oneText name={quoteattr(k)}>{escape(str(v))}</oneText>"
            for k, v in values.items()
        )
        await self._send(
            f"<newTextVector device={quoteattr(device)} name={quoteattr(name)}>{items}</newTextVector>"
        )

    async def wait_for(self, device: str, name: str, timeout: float = 10.0) -> Property:
        """Attend qu'une propriété soit définie."""
        deadline = asyncio.get_event_loop().time() + timeout
        while asyncio.get_event_loop().time() < deadline:
            prop = self.get(device, name)
            if prop is not None:
                return prop
            await asyncio.sleep(0.2)
        raise TimeoutError(f"propriété {device}.{name} absente après {timeout}s")

    async def wait_state(self, device: str, name: str, states=("Ok", "Idle"),
                         timeout: float = 30.0) -> Property:
        """Attend que la propriété quitte l'état Busy."""
        deadline = asyncio.get_event_loop().time() + timeout
        while asyncio.get_event_loop().time() < deadline:
            prop = self.get(device, name)
            if prop is not None and prop.state in states:
                return prop
            if prop is not None and prop.state == "Alert":
                raise RuntimeError(f"{device}.{name} en état Alert")
            await asyncio.sleep(0.2)
        raise TimeoutError(f"{device}.{name} toujours Busy après {timeout}s")
