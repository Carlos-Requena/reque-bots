"""HTTP checks for the RVC worker with a stand-in engine. Run with the rvc-venv Python."""

import asyncio
import http.client
import socket
import threading
import time
import unittest
from unittest import mock

import uvicorn

import server


class FakeEngine:
    received: list[int] = []

    def convert(self, wav, _settings):
        assert isinstance(wav, bytes)
        self.received.append(len(wav))
        return b"RIFF"


class ConvertLimits(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        patch = mock.patch.object(server, "Engine", FakeEngine)
        patch.start()
        cls.addClassCleanup(patch.stop)
        listener = socket.create_server(("127.0.0.1", 0))
        cls.port = listener.getsockname()[1]
        worker = uvicorn.Server(uvicorn.Config(server.create_app(None), log_level="error"))
        thread = threading.Thread(target=worker.run, args=([listener],))
        thread.start()
        cls.addClassCleanup(thread.join)
        cls.addClassCleanup(setattr, worker, "should_exit", True)
        while not worker.started:
            time.sleep(0.01)

    def setUp(self):
        FakeEngine.received.clear()

    def convert_chunked(self, size):
        connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=30)
        self.addCleanup(connection.close)
        block = bytes(1024 * 1024)
        connection.putrequest("POST", "/convert")
        connection.putheader("Transfer-Encoding", "chunked")
        connection.endheaders()
        for start in range(0, size, len(block)):
            chunk = block[: size - start]
            connection.send(b"%x\r\n%b\r\n" % (len(chunk), chunk))
        connection.send(b"0\r\n\r\n")
        return connection.getresponse().status

    def test_chunked_body_at_the_limit_is_converted(self):
        self.assertEqual(self.convert_chunked(server.MAX_WAV_BYTES), 200)
        self.assertEqual(FakeEngine.received, [server.MAX_WAV_BYTES])

    def test_chunked_body_over_the_limit_is_refused(self):
        self.assertEqual(self.convert_chunked(server.MAX_WAV_BYTES + 1), 413)
        self.assertEqual(FakeEngine.received, [])

    def test_declared_length_is_checked_before_the_body(self):
        for length, status in ((str(server.MAX_WAV_BYTES + 1), 413), ("many", 400)):
            with self.subTest(length=length), socket.create_connection(("127.0.0.1", self.port), 10) as client:
                client.sendall(f"POST /convert HTTP/1.1\r\nHost: x\r\nContent-Length: {length}\r\n\r\n".encode())
                self.assertIn(f" {status} ".encode(), client.recv(1024).splitlines()[0])
        self.assertEqual(FakeEngine.received, [])


class DeclaredLength(unittest.TestCase):
    """uvicorn refuses a bad length itself, so this calls the worker's own check."""

    def test_rejects_a_length_that_is_not_a_number(self):
        request = server.Request({"type": "http", "headers": [(b"content-length", b"many")]})
        with self.assertRaises(server.HTTPException) as caught:
            asyncio.run(server.read_body(request))
        self.assertEqual((caught.exception.status_code, caught.exception.detail), (400, "Invalid Content-Length"))


if __name__ == "__main__":
    unittest.main()
