"""Run with /usr/bin/python -B -m unittest test_live from this directory."""

import unittest
from unittest.mock import Mock, patch

import live


class Coordinates(unittest.TestCase):
    def test_fractional_scale_portrait_negative_offset(self):
        monitor = {
            "x": -864,
            "y": -108,
            "width": 1920,
            "height": 1080,
            "scale": 1.25,
            "transform": 3,
        }
        self.assertEqual(live.dimensions(monitor), (864, 1536))
        self.assertEqual(live.point(monitor, (810, 1440), 0, 0), (-864, -108))
        self.assertEqual(live.point(monitor, (810, 1440), 809, 1439), (-1, 1427))

    def test_image_pixels_and_invalid_points(self):
        monitor = {
            "x": 1920,
            "y": 108,
            "width": 1920,
            "height": 1080,
            "scale": 1.25,
            "transform": 0,
        }
        self.assertEqual(live.point(monitor, (1440, 810), 720, 405), (2688, 540))
        for x, y in ((-1, 0), (1440, 0), (0, 810), (1.2, 0), (None, 0), (True, 1)):
            with self.assertRaises(live.Refused):
                live.point(monitor, (1440, 810), x, y)


class Safety(unittest.TestCase):
    def setUp(self):
        self.session = live.Session()
        self.input = {
            "action": "click",
            "frame": "first",
            "verification": "Entry visible",
            "x": 25,
            "y": 12,
        }

    def test_activation_and_single_use_evidence(self):
        with self.assertRaises(live.Refused):
            self.session.consume({"action": "observe"})
        self.session.state = "active"
        self.session.frame = {"id": "first"}
        for update in ({"frame": "wrong"}, {"verification": " "}):
            with self.assertRaises(live.Refused):
                self.session.consume(self.input | update)
        self.session.consume(self.input)
        with self.assertRaises(live.Refused):
            self.session.consume(self.input)

    def test_takeover_requires_fresh_observation_and_stop_is_terminal(self):
        self.session.state = "active"
        self.session.frame = {"id": "first"}
        self.session.pause()
        self.session.resume()
        with self.assertRaises(live.Refused):
            self.session.consume(self.input)
        self.session.consume({"action": "observe"})
        self.session.stop()
        self.session.resume()
        self.session.pause()
        for request in (self.input, {"action": "observe"}):
            with self.assertRaisesRegex(live.Refused, "stopped"):
                self.session.consume(request)

    def test_loop_budget_survives_fresh_frames(self):
        self.session.state = "active"
        for index in range(3):
            self.session.frame = {"id": str(index)}
            self.session.consume(self.input | {"frame": str(index)})
        self.session.frame = {"id": "first"}
        with self.assertRaisesRegex(live.Refused, "Repeated"):
            self.session.consume(self.input)
        self.assertEqual(self.session.state, "paused")
        self.session.resume()
        self.session.steps = 60
        with self.assertRaisesRegex(live.Refused, "stopped"):
            self.session.consume({"action": "observe"})

    def test_session_lock_and_timeout(self):
        self.session.state = "active"
        with (
            patch.object(live, "session", self.session, create=True),
            patch.object(live, "query", return_value={"locked": True}),
            self.assertRaisesRegex(live.Refused, "stopped"),
        ):
            live.unlocked()
        session = live.Session()
        session.deadline = 0
        with self.assertRaisesRegex(live.Refused, "stopped"):
            session.check()

    def test_emergency_stop_mid_motion_cancels_remaining_input(self):
        self.session.state = "active"

        def interrupt(_):
            self.session.stop()

        with (
            patch.object(live, "session", self.session, create=True),
            patch.object(live, "cursor", return_value=(0, 0)),
            patch.object(live, "dispatch", side_effect=interrupt) as send,
            patch.object(live, "pump", side_effect=lambda *_: self.session.check()),
        ):
            with self.assertRaisesRegex(live.Refused, "stopped"):
                live.move_to((900, 700))
            self.assertEqual(send.call_count, 1)

    def test_changed_focus_cancels_approved_action(self):
        frame = {"layout": {"DP-1": {}}, "name": "DP-1", "active": "old", "size": (512, 512)}
        with (
            patch.object(live, "review"),
            patch.object(live, "layout", return_value=frame["layout"]),
            patch.object(live, "active", return_value="new"),
            patch.object(live, "type_text") as send,
        ):
            with self.assertRaisesRegex(live.Refused, "Focus"):
                live.perform({"action": "type", "value": "hello"}, frame)
            send.assert_not_called()

    def test_focus_change_mid_typing_terminates_keyboard_helper(self):
        self.session.state = "active"
        proc = Mock()
        proc.poll.return_value = None

        def drain(*_):
            if proc.stdin.write.called:
                self.session.compositor_event(b"activewindowv2>>deadcafe")
            self.session.check()

        with (
            patch.object(live, "session", self.session, create=True),
            patch.object(live, "seat", Mock(), create=True),
            patch.object(live, "cursor", return_value=(20, 40)),
            patch.object(live, "active", return_value="original"),
            patch.object(live, "pump", side_effect=drain),
            patch.object(live.subprocess, "Popen") as spawn,
        ):
            spawn.return_value.__enter__.return_value = proc
            with self.assertRaisesRegex(live.Refused, "Paused"):
                live.type_text("test", "original")
            proc.kill.assert_called_once()
            self.assertFalse(self.session.typing)

    def test_drag_releases_on_interruption(self):
        m = {"x": 0, "y": 0, "width": 512, "height": 512, "scale": 1, "transform": 0}
        frame = {"layout": {"DP-1": m}, "name": "DP-1", "active": "original", "size": (512, 512)}
        seat = Mock()
        with (
            patch.object(live, "seat", seat, create=True),
            patch.object(live, "overlay", Mock(covers=lambda _: False), create=True),
            patch.object(live, "review"),
            patch.object(live, "layout", return_value=frame["layout"]),
            patch.object(live, "active", return_value="original"),
            patch.object(live, "unlocked"),
            patch.object(live, "capture", return_value=(b"", frame["size"])),
            patch.object(live, "sample", return_value=[]),
            patch.object(live, "pump"),
            patch.object(live, "move_to", side_effect=[None, live.Refused("stopped")]),
        ):
            with self.assertRaisesRegex(live.Refused, "stopped"):
                live.perform(self.input | {"action": "drag", "toX": 410, "toY": 409}, frame)
            self.assertEqual(
                [c.args for c in seat.button.call_args_list], [("left", True), ("left", False)]
            )

    def test_rejects_shells_and_untrusted_shortcuts(self):
        self.assertEqual(live.shortcut("Ctrl+Shift+A"), ("CTRL SHIFT", "a"))
        for key in ("F12", "ctrl+ctrl+a", "ctrl+q;quit", 'a"})', "super+exec"):
            with self.assertRaises(live.Refused):
                live.shortcut(key)
        for app in ("../../foo.desktop", "sh -c whoami", "--help", "shell.desktop;rm"):
            with self.assertRaises(live.Refused):
                live.application(app)
