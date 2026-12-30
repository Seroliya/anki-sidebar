"""The pure window protocol is testable without aqt, Qt or a live collection."""

import importlib.util
import hmac
import json
import os
import unittest
from pathlib import Path
from unittest.mock import patch

file = Path(__file__).resolve().parents[1] / "anki_addon" / "protocol.py"
spec = importlib.util.spec_from_file_location("panel_protocol", file)
protocol = importlib.util.module_from_spec(spec)
spec.loader.exec_module(protocol)


class ProtocolTests(unittest.TestCase):
    def setUp(self):
        self.geometry = [600, 64, 400, 698, 1000, 800]
        self.frame = dict(v=1, op="place", pid=10, parent=20, rect=self.geometry)

    def test_accepted_commands(self):
        self.assertEqual(protocol.parse(self.frame), ("place", 20, 10, tuple(self.geometry)))
        for op in ("cover", "detach", "release", "quit"):
            self.assertEqual(protocol.parse(dict(self.frame, op=op)), (op, 20, 10, None))

    def test_quit_takes_only_a_well_formed_optional_launch_token(self):
        token = "d0fa7c00-3be1-4058-b1fc-792048464808"
        frame = dict(self.frame, op="quit", token=token)
        self.assertEqual(protocol.parse(frame), ("quit", 20, 10, token))
        for value in (None, False, 42, {}, [], "", token + "\n", token + "0", "f" * 36):
            self.assertIsNone(protocol.parse(dict(frame, token=value)))

    def test_malformed_or_hostile_commands(self):
        for value in (None, {}, [], 1, "place"):
            self.assertIsNone(protocol.parse(value))
        for field, values in {
            "pid": (None, -1, True, 0, 2**32, 5.0),
            "parent": ("20", False, 0, 2**32),
            "op": ("", "run", "answer", "sql", ["place"], None),
            "v": (False, True, 1.0, 2, "1"),
            "rect": (None, [], self.geometry + [0], [True, 0, 360, 420, 500, 500],
                     [-1, 0, 300, 400, 500, 500], [1, 0, 500, 400, 500, 500],
                     [0, 0, 229, 180, 500, 500], [0, 0, 230, 179, 500, 500],
                     [0, 0, 230, 180, 32769, 500]),
        }.items():
            for value in values:
                with self.subTest(field=field, value=value):
                    self.assertIsNone(protocol.parse(dict(self.frame, **{field: value})))

    def test_monitor_origin_dpi_and_right_edge(self):
        self.assertEqual(protocol.to_screen(self.geometry, (-1920, -100, 1500, 1200)),
                         (-1020, -4, 600, 1047))
        for pixel_width in (1000, 1251, 1333, 1500, 2000):
            x, y, w, h = protocol.to_screen(self.geometry, (71, 25, pixel_width, 900))
            self.assertEqual(x + w, 71 + pixel_width)
            self.assertGreaterEqual(y, 25)
            self.assertLessEqual(y + h, 25 + 900)

    def test_two_adjacent_panes_share_a_pixel_boundary(self):
        screen = (15, 21, 1431, 1079)
        left = protocol.to_screen((0, 0, 373, 400, 1003, 700), screen)
        right = protocol.to_screen((373, 0, 630, 400, 1003, 700), screen)
        self.assertEqual(left[0] + left[2], right[0])

    def test_address_does_not_include_username(self):
        self.assertRegex(protocol.pipe_name(), r"^dsh-anki-panel-v1-[0-9a-f]{16}$")

    def test_codex_envelope_checks_both_installation_and_frame(self):
        key = bytes(range(32))
        config = dict(key=key.hex(), node=r"C:\Program Files\nodejs\node.exe")

        def envelope(frame):
            raw = json.dumps(frame, separators=(",", ":"))
            return dict(v=2, frame=raw, mac=hmac.new(key, raw.encode(), "sha256").hexdigest())

        rect = [0, 0, 1268, 1210, 1268, 1285]
        frame = dict(self.frame, rect=rect, take=True)
        signed = envelope(frame)
        with patch.dict(os.environ, LOCALAPPDATA="fixture"), patch.object(Path, "read_text") as read:
            read.return_value = json.dumps(config)
            result, node, take = protocol.unpack(signed)
            self.assertEqual(result, ("place", 20, 10, tuple(rect)))
            self.assertEqual(str(node), config["node"])
            self.assertTrue(take)
            self.assertIsNone(protocol.unpack(dict(signed, mac="0" * 64)))
            self.assertIsNone(protocol.unpack(dict(signed, frame=signed["frame"].replace("place", "quit"))))
            self.assertIsNone(protocol.unpack(envelope(dict(frame, rect=self.geometry))))
            self.assertIsNone(protocol.unpack(envelope(dict(frame, rect=[0, 0, 900, 400, 900, 400]))))
            for invalid in ("not JSON", "[]", "{}", json.dumps(dict(config, node="node.exe")),
                            json.dumps(dict(config, node=r"C:\bin\other.exe"))):
                read.return_value = invalid
                self.assertIsNone(protocol.unpack(signed))
            read.side_effect = OSError("missing")
            self.assertIsNone(protocol.unpack(signed))
            self.assertEqual(protocol.unpack(self.frame), (protocol.parse(self.frame), None, False))

    def test_codex_uses_physical_pixels_with_space_for_browser_and_footer(self):
        rect = (0, 0, 1268, 1210, 1268, 1285)
        self.assertEqual(protocol.codex_rect(rect, (0, 0, 2560, 1528)), (1300, 251, 1260, 1202))
        self.assertEqual(protocol.codex_rect(rect, (-2560, -150, 2560, 1528)), (-1260, 101, 1260, 1202))
        self.assertIsNone(protocol.codex_rect(rect, (0, 0, 1024, 768)))


if __name__ == "__main__":
    unittest.main()
