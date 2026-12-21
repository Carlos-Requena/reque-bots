"""HTTP checks for the Fish Audio worker with a stand-in model. Run with the fish-venv Python."""

import http.client
import json
import socket
import tempfile
import threading
import time
import unittest
from functools import lru_cache
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

import mlx.core as mx
import uvicorn

import server


class FakeModel:
    sample_rate = server.OUTPUT_RATE
    segments: list[list[float]] = []
    error: Exception | None = None

    def generate(self, text, reference_prompt):
        if self.error:
            raise self.error
        for segment in self.segments:
            yield SimpleNamespace(audio=mx.array(segment, dtype=mx.float32))


model = FakeModel()


class FakeEngine(server.Engine):
    def __init__(self, _model_id):
        self.model = model
        self.reference = lru_cache(maxsize=8)(self._encode_reference)


class TtsErrors(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        patch = mock.patch.object(server, "Engine", FakeEngine)
        patch.start()
        cls.addClassCleanup(patch.stop)
        listener = socket.create_server(("127.0.0.1", 0))
        cls.port = listener.getsockname()[1]
        worker = uvicorn.Server(uvicorn.Config(server.create_app("fake"), log_level="critical"))
        thread = threading.Thread(target=worker.run, args=([listener],))
        thread.start()
        cls.addClassCleanup(thread.join)
        cls.addClassCleanup(setattr, worker, "should_exit", True)
        while not worker.started:
            time.sleep(0.01)

    def setUp(self):
        model.segments = [[0.1, 0.2], [0.3]]
        model.error = None

    def tts(self, **body):
        connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=30)
        self.addCleanup(connection.close)
        connection.request("POST", "/tts", json.dumps(body), {"Content-Type": "application/json"})
        response = connection.getresponse()
        return response.status, response.read()

    def test_speaks(self):
        status, wav = self.tts(text="はい", prompt_text="x" * 1000)
        self.assertEqual((status, wav[:4]), (200, b"RIFF"))

    def test_refuses_blank_text_and_a_long_prompt(self):
        self.assertEqual(self.tts(text="   "), (400, b'{"detail":"Text must not be empty"}'))
        self.assertEqual(self.tts(text="はい", prompt_text="x" * 1001)[0], 422)

    def test_refuses_a_corrupt_reference(self):
        with tempfile.TemporaryDirectory() as folder:
            reference = Path(folder) / "ref.wav"
            reference.write_text("not audio")
            status, body = self.tts(text="はい", ref_audio_path=str(reference))
        self.assertEqual(status, 400)
        self.assertIn(b"Invalid reference audio file", body)

    def test_refuses_empty_or_invalid_output(self):
        for segments in ([], [[]], [[0.1, float("nan")]], [[float("inf")]]):
            with self.subTest(segments=segments):
                model.segments = segments
                self.assertEqual(self.tts(text="はい")[0], 400)

    def test_clears_the_cache_when_generation_fails(self):
        model.error = RuntimeError("out of memory")
        with mock.patch.object(server.mx, "clear_cache") as clear_cache:
            self.assertEqual(self.tts(text="はい")[0], 500)
        clear_cache.assert_called_once_with()


if __name__ == "__main__":
    unittest.main()
