"""Read-only local HWiNFO SM2 temperatures. Never create or persist a mapping."""
import ctypes
import os
import struct
import time

# Packed SM2 header and original labels. Later revisions append fields to each
# record, so use the producer's strides, not the sizes of the known prefixes.
_HEADER = struct.Struct("<4sIIq6I")
_READING = struct.Struct("<II4x128s128x16sd")
_MAPPING = r"Global\HWiNFO_SENS_SM2"


def degrees(value, unit=b"C"):
    if unit.endswith(b"F"):
        value = (value - 32) * 5 / 9
    elif not unit.endswith(b"C"):
        return None
    return round(value) if 0 < value <= 150 else None


def _layout(header):
    magic, version, _, stamp, sensors, stride, count, readings, size, total = _HEADER.unpack(header)
    end = readings + size * total
    if (magic != b"HWiS" or version != 2 or not -2 <= time.time() - stamp <= 15
            or sensors < _HEADER.size or stride < 264 or size < 316
            or readings < sensors + stride * count or end > 8 * 1024**2):
        raise ValueError("Invalid or stale sensor data")
    return sensors, stride, count, readings, size, end


def _copy_mapping(name):
    # mmap(tagname=...) would also create a missing mapping. Open existing
    # read-only views with explicit lengths so a truncated section fails safely.
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    pointer = ctypes.c_void_p
    open_mapping = kernel.OpenFileMappingW
    open_mapping.argtypes = (ctypes.c_uint32, ctypes.c_int, ctypes.c_wchar_p)
    open_mapping.restype = pointer
    view = kernel.MapViewOfFile
    view.argtypes = (pointer, ctypes.c_uint32, ctypes.c_uint32, ctypes.c_uint32, ctypes.c_size_t)
    view.restype = pointer
    read_only = 4  # FILE_MAP_READ
    handle = open_mapping(read_only, False, name)
    if not handle:
        return None

    def read(length):
        address = view(handle, read_only, 0, 0, length)
        if not address:
            raise OSError("Sensor memory unavailable")
        try:
            return ctypes.string_at(address, length)
        finally:
            kernel.UnmapViewOfFile(pointer(address))

    try:
        header = read(_HEADER.size)
        data = read(_layout(header)[-1])
        return data if data.startswith(header) and read(_HEADER.size) == header else None
    finally:
        kernel.CloseHandle(pointer(handle))


def _label(raw):
    return raw.partition(b"\0")[0].strip().lower()


def _parse(data, gpu_name):
    sensors, stride, count, readings, size, end = _layout(data[:_HEADER.size])
    if len(data) < end:
        return {}
    result = {}
    gpu = gpu_name.encode("utf-8").lower() if gpu_name else None
    for pos in range(readings, end, size):
        kind, index, label, unit, value = _READING.unpack_from(data, pos)
        if kind != 1 or index >= count:  # SENSOR_TYPE_TEMP
            continue
        temp = degrees(value, unit.partition(b"\0")[0].strip())
        if temp is None:
            continue
        start = sensors + index * stride + 8
        device = _label(data[start:start + 128])
        name = _label(label)
        if device.startswith(b"cpu [#0]") and name in (b"cpu package", b"cpu (tctl/tdie)"):
            result.setdefault("cpu", temp)
        elif gpu and device.startswith((b"gpu [", b"dgpu [")):
            if device.partition(b":")[2].partition(b":")[0].strip() != gpu:
                continue
            if name in (b"gpu hot spot temperature", b"gpu hotspot temperature"):
                result["hotspot"] = temp
            elif name in (b"gpu memory junction temperature", b"gpu memory temperature"):
                result["vram"] = temp
    return result


def shared_temperatures(gpu_name):
    if os.name != "nt":
        return {}
    try:
        data = _copy_mapping(_MAPPING)
        return _parse(data, gpu_name) if data else {}
    except (OSError, ValueError, struct.error):
        return {}
