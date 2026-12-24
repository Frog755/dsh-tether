#!/usr/bin/env python3
"""
Zero-dependency HTTP/1.1 + SSE binary-multiplexed reverse WebSocket relay (Python 3.10+ stdlib).

Listens on loopback (behind Nginx TLS 1.3 + HTTP/2):
- GET /__dsh_tunnel__   -> authenticated WebSocket tunnel from home PC (atomically replaces stale tunnel)
- GET /__tunnel_health  -> JSON health & live RTT telemetry
- All other requests    -> multiplexed over the active WSS tunnel with zero buffering (TCP_NODELAY)
"""

from __future__ import annotations

import asyncio
import base64
import hashlib
import hmac
import json
import os
import signal
import socket
import struct
import sys
import time
from typing import Dict, Optional, Tuple

WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC5B11B"

# Binary mux frame types: [1B type][4B stream_id BE][payload]
F_REQ_START = 0x01
F_REQ_BODY = 0x02
F_REQ_END = 0x03
F_REQ_ABORT = 0x04
F_RES_HEAD = 0x11
F_RES_BODY = 0x12
F_RES_END = 0x13
F_RES_ERR = 0x14
F_PING = 0x20
F_PONG = 0x21

HOP_BY_HOP = {
    "connection",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "te",
    "trailers",
    "transfer-encoding",
    "upgrade",
    "host",
}

MAX_HEADER_BYTES = 128 * 1024
MAX_STREAMS = 256
PING_INTERVAL_S = 10.0
DEAD_TIMEOUT_S = 28.0
REQ_HEAD_TIMEOUT_S = 25.0


def log(msg: str) -> None:
    ts = time.strftime("%Y-%m-%d %H:%M:%S")
    print(f"[{ts}] {msg}", flush=True)


def set_nodelay(writer: asyncio.StreamWriter) -> None:
    sock = writer.get_extra_info("socket")
    if sock is not None:
        try:
            sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        except OSError:
            pass


def encode_ws_frame(opcode: int, payload: bytes) -> bytes:
    header = bytearray([0x80 | opcode])
    n = len(payload)
    if n < 126:
        header.append(n)
    elif n < 65536:
        header.append(126)
        header.extend(struct.pack("!H", n))
    else:
        header.append(127)
        header.extend(struct.pack("!Q", n))
    return bytes(header) + payload


async def read_ws_message(reader: asyncio.StreamReader) -> Optional[Tuple[int, bytes]]:
    """Read one complete (possibly fragmented) RFC 6455 message. Returns (opcode, payload) or None on EOF."""
    msg_opcode: Optional[int] = None
    chunks = []
    while True:
        try:
            head = await reader.readexactly(2)
        except (asyncio.IncompleteReadError, ConnectionError, OSError):
            return None
        b0, b1 = head[0], head[1]
        fin = (b0 & 0x80) != 0
        opcode = b0 & 0x0F
        masked = (b1 & 0x80) != 0
        length = b1 & 0x7F
        if length == 126:
            length = struct.unpack("!H", await reader.readexactly(2))[0]
        elif length == 127:
            length = struct.unpack("!Q", await reader.readexactly(8))[0]
        if length > 64 * 1024 * 1024:
            raise ValueError("WebSocket frame too large")
        mask = await reader.readexactly(4) if masked else None
        data = await reader.readexactly(length) if length > 0 else b""
        if mask:
            n = len(data)
            if n >= 16:
                full_mask = (mask * ((n // 4) + 1))[:n]
                data = (int.from_bytes(data, "big") ^ int.from_bytes(full_mask, "big")).to_bytes(n, "big")
            else:
                data = bytes(b ^ mask[i & 3] for i, b in enumerate(data))

        if opcode >= 0x08:
            # Control frame (may appear between fragmented data frames).
            return (opcode, data)

        if msg_opcode is None:
            msg_opcode = opcode
        chunks.append(data)
        if fin:
            return (msg_opcode, b"".join(chunks))


class TunnelSession:
    def __init__(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter, relay: "RelayServer"):
        self.reader = reader
        self.writer = writer
        self.relay = relay
        self.send_lock = asyncio.Lock()
        self.closed = False
        self.connected_at = time.monotonic()
        self.last_seen = time.monotonic()
        self.rtt_ms: Optional[float] = None
        self.streams: Dict[int, "HttpStream"] = {}

    async def send_ws(self, opcode: int, payload: bytes) -> None:
        if self.closed:
            raise ConnectionError("tunnel closed")
        frame = encode_ws_frame(opcode, payload)
        async with self.send_lock:
            if self.closed:
                raise ConnectionError("tunnel closed")
            self.writer.write(frame)
            await self.writer.drain()

    async def send_mux(self, ftype: int, stream_id: int, payload: bytes = b"") -> None:
        await self.send_ws(0x02, struct.pack("!BI", ftype, stream_id) + payload)

    async def close(self, reason: str = "closed") -> None:
        if self.closed:
            return
        self.closed = True
        try:
            self.writer.write(encode_ws_frame(0x08, b""))
            await self.writer.drain()
        except Exception:
            pass
        try:
            self.writer.close()
            await self.writer.wait_closed()
        except Exception:
            pass
        for s in list(self.streams.values()):
            s.fail(503, f"tunnel disconnected: {reason}")
        self.streams.clear()

    async def ping_loop(self) -> None:
        while not self.closed:
            await asyncio.sleep(PING_INTERVAL_S)
            if self.closed:
                break
            idle = time.monotonic() - self.last_seen
            if idle > DEAD_TIMEOUT_S:
                log(f"tunnel idle timeout ({idle:.1f}s), closing")
                await self.close("ping timeout")
                break
            now_ms = int(time.time() * 1000)
            try:
                await self.send_mux(F_PING, 0, struct.pack("!Q", now_ms))
            except Exception:
                await self.close("ping send failed")
                break

    async def read_loop(self) -> None:
        try:
            while not self.closed:
                msg = await read_ws_message(self.reader)
                if msg is None:
                    break
                opcode, data = msg
                self.last_seen = time.monotonic()
                if opcode == 0x08:
                    break
                if opcode == 0x09:
                    await self.send_ws(0x0A, data)
                    continue
                if opcode == 0x0A:
                    continue
                if opcode != 0x02 or len(data) < 5:
                    continue
                ftype, stream_id = struct.unpack("!BI", data[:5])
                payload = data[5:]
                if ftype == F_PING:
                    await self.send_mux(F_PONG, 0, payload)
                elif ftype == F_PONG:
                    if len(payload) == 8:
                        sent_ms = struct.unpack("!Q", payload)[0]
                        self.rtt_ms = max(0.0, time.time() * 1000 - sent_ms)
                else:
                    stream = self.streams.get(stream_id)
                    if stream is not None:
                        stream.on_frame(ftype, payload)
        except Exception as exc:
            log(f"tunnel read error: {exc!r}")
        finally:
            await self.close("eof")


class HttpStream:
    def __init__(self, stream_id: int):
        self.stream_id = stream_id
        self.head_future: asyncio.Future = asyncio.get_running_loop().create_future()
        self.body_queue: asyncio.Queue = asyncio.Queue()
        self.ended = False

    def on_frame(self, ftype: int, payload: bytes) -> None:
        if ftype == F_RES_HEAD:
            if not self.head_future.done():
                try:
                    self.head_future.set_result(json.loads(payload.decode("utf-8")))
                except Exception as exc:
                    self.head_future.set_exception(exc)
        elif ftype == F_RES_BODY:
            if not self.ended:
                try:
                    self.body_queue.put_nowait(payload)
                except asyncio.QueueFull:
                    pass
        elif ftype == F_RES_END:
            if not self.ended:
                self.ended = True
                if not self.head_future.done():
                    self.head_future.set_result({"status": 204, "headers": {}})
                try:
                    self.body_queue.put_nowait(None)
                except asyncio.QueueFull:
                    pass
        elif ftype == F_RES_ERR:
            try:
                info = json.loads(payload.decode("utf-8"))
                self.fail(int(info.get("status", 502)), str(info.get("message", "upstream error")))
            except Exception:
                self.fail(502, "upstream error")

    def fail(self, status: int, message: str) -> None:
        if not self.head_future.done():
            self.head_future.set_exception(UpstreamError(status, message))
        if not self.ended:
            self.ended = True
            try:
                self.body_queue.put_nowait(None)
            except asyncio.QueueFull:
                pass


class UpstreamError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status
        self.message = message


async def read_http_head(reader: asyncio.StreamReader) -> Optional[Tuple[str, str, Dict[str, str]]]:
    raw = bytearray()
    while b"\r\n\r\n" not in raw:
        try:
            chunk = await asyncio.wait_for(reader.readuntil(b"\n"), timeout=120.0)
        except (asyncio.IncompleteReadError, asyncio.TimeoutError, ConnectionError, OSError):
            return None
        raw.extend(chunk)
        if len(raw) > MAX_HEADER_BYTES:
            raise ValueError("HTTP headers too large")
    text = raw.decode("iso-8859-1")
    lines = text.split("\r\n")
    req_line = lines[0].split(" ")
    if len(req_line) < 2:
        return None
    method, path = req_line[0], req_line[1]
    headers: Dict[str, str] = {}
    for line in lines[1:]:
        if not line:
            continue
        if ":" not in line:
            continue
        k, v = line.split(":", 1)
        headers[k.strip().lower()] = v.strip()
    return method, path, headers


async def write_json_response(
    writer: asyncio.StreamWriter, status: int, reason: str, obj: dict, keep_alive: bool = True
) -> None:
    body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
    conn_hdr = "keep-alive" if keep_alive else "close"
    head = (
        f"HTTP/1.1 {status} {reason}\r\n"
        f"Content-Type: application/json; charset=utf-8\r\n"
        f"Content-Length: {len(body)}\r\n"
        f"Connection: {conn_hdr}\r\n\r\n"
    ).encode("ascii")
    writer.write(head + body)
    await writer.drain()


class RelayServer:
    def __init__(self, host: str, port: int, secret: str, tunnel_path: str):
        self.host = host
        self.port = port
        self.secret = secret
        self.tunnel_path = tunnel_path
        self.tunnel: Optional[TunnelSession] = None
        self.next_stream_id = 1
        self.started_at = time.monotonic()
        self.total_requests = 0
        self.reconnects = 0

    def _alloc_stream_id(self) -> int:
        sid = self.next_stream_id
        self.next_stream_id = (sid + 1) & 0x7FFFFFFF
        if self.next_stream_id == 0:
            self.next_stream_id = 1
        return sid

    async def handle_client(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        set_nodelay(writer)
        try:
            while True:
                parsed = await read_http_head(reader)
                if parsed is None:
                    break
                method, path, headers = parsed
                pure_path = path.split("?", 1)[0]
                conn_hdr = headers.get("connection", "").lower()
                keep_alive = "close" not in conn_hdr

                if pure_path == self.tunnel_path:
                    await self._handle_tunnel_upgrade(reader, writer, headers)
                    return

                if pure_path == "/__tunnel_health":
                    t = self.tunnel
                    connected = t is not None and not t.closed
                    await write_json_response(
                        writer,
                        200 if connected else 503,
                        "OK" if connected else "Service Unavailable",
                        {
                            "ok": connected,
                            "connected": connected,
                            "rttMs": round(t.rtt_ms, 1) if (t and t.rtt_ms is not None) else None,
                            "lastSeenMsAgo": round((time.monotonic() - t.last_seen) * 1000) if t else None,
                            "activeStreams": len(t.streams) if t else 0,
                            "totalRequests": self.total_requests,
                            "reconnects": self.reconnects,
                            "uptimeSec": round(time.monotonic() - self.started_at, 1),
                        },
                        keep_alive=keep_alive,
                    )
                    if not keep_alive:
                        break
                    continue

                ok = await self._proxy_http(method, path, headers, reader, writer, keep_alive)
                if not ok or not keep_alive:
                    break
        except Exception as exc:
            log(f"client handler error: {exc!r}")
        finally:
            try:
                writer.close()
                await writer.wait_closed()
            except Exception:
                pass

    async def _handle_tunnel_upgrade(
        self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter, headers: Dict[str, str]
    ) -> None:
        auth = headers.get("authorization", "")
        expected = f"Bearer {self.secret}"
        if not self.secret or not hmac.compare_digest(auth, expected):
            await write_json_response(writer, 401, "Unauthorized", {"ok": False, "error": "unauthorized"}, keep_alive=False)
            return
        ws_key = headers.get("sec-websocket-key", "")
        if not ws_key:
            await write_json_response(writer, 400, "Bad Request", {"ok": False, "error": "missing ws key"}, keep_alive=False)
            return
        accept = base64.b64encode(hashlib.sha1((ws_key + WS_GUID).encode("ascii")).digest()).decode("ascii")
        resp = (
            "HTTP/1.1 101 Switching Protocols\r\n"
            "Upgrade: websocket\r\n"
            "Connection: Upgrade\r\n"
            f"Sec-WebSocket-Accept: {accept}\r\n\r\n"
        ).encode("ascii")
        writer.write(resp)
        await writer.drain()

        # Atomically replace any previous tunnel session (zero zombie port lock!).
        old = self.tunnel
        session = TunnelSession(reader, writer, self)
        self.tunnel = session
        if old is not None and not old.closed:
            self.reconnects += 1
            log("replacing previous tunnel session atomically")
            asyncio.create_task(old.close("replaced"))
        else:
            log("tunnel session connected")

        ping_task = asyncio.create_task(session.ping_loop())
        try:
            await session.read_loop()
        finally:
            ping_task.cancel()
            if self.tunnel is session:
                self.tunnel = None
            log("tunnel session disconnected")

    async def _read_req_body_to_tunnel(
        self, reader: asyncio.StreamReader, headers: Dict[str, str], tunnel: TunnelSession, stream_id: int
    ) -> None:
        te = headers.get("transfer-encoding", "").lower()
        if "chunked" in te:
            while True:
                line = await reader.readuntil(b"\n")
                size_str = line.split(b";", 1)[0].strip()
                size = int(size_str, 16)
                if size == 0:
                    await reader.readuntil(b"\r\n")
                    break
                rem = size
                while rem > 0:
                    chunk = await reader.readexactly(min(rem, 65536))
                    await tunnel.send_mux(F_REQ_BODY, stream_id, chunk)
                    rem -= len(chunk)
                await reader.readexactly(2)  # CRLF
        elif "content-length" in headers:
            rem = int(headers["content-length"])
            while rem > 0:
                chunk = await reader.read(min(rem, 65536))
                if not chunk:
                    break
                await tunnel.send_mux(F_REQ_BODY, stream_id, chunk)
                rem -= len(chunk)
        await tunnel.send_mux(F_REQ_END, stream_id)

    async def _proxy_http(
        self,
        method: str,
        path: str,
        headers: Dict[str, str],
        reader: asyncio.StreamReader,
        writer: asyncio.StreamWriter,
        keep_alive: bool,
    ) -> bool:
        self.total_requests += 1
        tunnel = self.tunnel
        if tunnel is None or tunnel.closed:
            await write_json_response(
                writer,
                503,
                "Service Unavailable",
                {"ok": False, "error": {"code": "tunnel-offline", "message": "host tunnel is reconnecting"}},
                keep_alive=keep_alive,
            )
            return True
        if len(tunnel.streams) >= MAX_STREAMS:
            await write_json_response(
                writer,
                503,
                "Service Unavailable",
                {"ok": False, "error": {"code": "tunnel-busy", "message": "too many concurrent streams"}},
                keep_alive=keep_alive,
            )
            return True

        stream_id = self._alloc_stream_id()
        stream = HttpStream(stream_id)
        tunnel.streams[stream_id] = stream

        fwd_headers = {k: v for k, v in headers.items() if k not in HOP_BY_HOP}
        start_payload = json.dumps({"method": method, "path": path, "headers": fwd_headers}).encode("utf-8")

        try:
            await tunnel.send_mux(F_REQ_START, stream_id, start_payload)
            await self._read_req_body_to_tunnel(reader, headers, tunnel, stream_id)
        except Exception:
            tunnel.streams.pop(stream_id, None)
            await write_json_response(
                writer,
                503,
                "Service Unavailable",
                {"ok": False, "error": {"code": "tunnel-write-failed", "message": "failed to forward request"}},
                keep_alive=False,
            )
            return False

        try:
            res_head = await asyncio.wait_for(stream.head_future, timeout=REQ_HEAD_TIMEOUT_S)
        except UpstreamError as ue:
            tunnel.streams.pop(stream_id, None)
            await write_json_response(
                writer,
                ue.status,
                "Bad Gateway",
                {"ok": False, "error": {"code": "upstream-error", "message": ue.message}},
                keep_alive=keep_alive,
            )
            return True
        except asyncio.TimeoutError:
            tunnel.streams.pop(stream_id, None)
            try:
                await tunnel.send_mux(F_REQ_ABORT, stream_id)
            except Exception:
                pass
            await write_json_response(
                writer,
                504,
                "Gateway Timeout",
                {"ok": False, "error": {"code": "upstream-timeout", "message": "host response timed out"}},
                keep_alive=keep_alive,
            )
            return True

        status = int(res_head.get("status", 200))
        res_headers: Dict[str, str] = {}
        for k, v in (res_head.get("headers") or {}).items():
            kl = str(k).lower()
            if kl in HOP_BY_HOP:
                continue
            res_headers[kl] = str(v)

        is_no_body = status in (204, 304) or method == "HEAD"
        has_cl = "content-length" in res_headers
        use_chunked = (not is_no_body) and (not has_cl)
        conn_val = "keep-alive" if keep_alive else "close"

        header_lines = [f"HTTP/1.1 {status} OK", f"Connection: {conn_val}"]
        if use_chunked:
            header_lines.append("Transfer-Encoding: chunked")
        for k, v in res_headers.items():
            header_lines.append(f"{k}: {v}")
        writer.write(("\r\n".join(header_lines) + "\r\n\r\n").encode("iso-8859-1"))
        await writer.drain()

        client_ok = True
        try:
            if not is_no_body:
                while True:
                    chunk = await stream.body_queue.get()
                    if chunk is None:
                        break
                    if not chunk:
                        continue
                    if use_chunked:
                        writer.write(f"{len(chunk):x}\r\n".encode("ascii") + chunk + b"\r\n")
                    else:
                        writer.write(chunk)
                    await writer.drain()
                if use_chunked:
                    writer.write(b"0\r\n\r\n")
                    await writer.drain()
        except (ConnectionError, OSError, BrokenPipeError):
            client_ok = False
            try:
                await tunnel.send_mux(F_REQ_ABORT, stream_id)
            except Exception:
                pass
        finally:
            tunnel.streams.pop(stream_id, None)
        return client_ok

    async def serve(self) -> None:
        server = await asyncio.start_server(
            self.handle_client,
            self.host,
            self.port,
            reuse_address=True,
            backlog=256,
        )
        addrs = ", ".join(str(s.getsockname()) for s in server.sockets or [])
        log(f"dsh-wss-relay listening on {addrs} tunnel_path={self.tunnel_path}")
        stop_event = asyncio.Event()
        loop = asyncio.get_running_loop()
        for sig in (signal.SIGINT, signal.SIGTERM):
            try:
                loop.add_signal_handler(sig, stop_event.set)
            except NotImplementedError:
                pass
        await stop_event.wait()
        server.close()
        await server.wait_closed()
        if self.tunnel:
            await self.tunnel.close("shutdown")


def main() -> None:
    host = os.environ.get("RELAY_HOST", "127.0.0.1")
    port = int(os.environ.get("RELAY_PORT", "39851"))
    secret = os.environ.get("TUNNEL_SECRET", "").strip()
    tunnel_path = os.environ.get("TUNNEL_PATH", "/__dsh_tunnel__")
    if not secret or len(secret) < 16:
        print("TUNNEL_SECRET (>=16 chars) is required", file=sys.stderr)
        sys.exit(2)
    asyncio.run(RelayServer(host, port, secret, tunnel_path).serve())


if __name__ == "__main__":
    main()
