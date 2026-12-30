"""Run the add-on's actual lifecycle code without a collection or a Windows desktop."""

import importlib.util
import os
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

SOURCE = Path(__file__).resolve().parents[1] / "anki_addon"
RECT = (610, 80, 390, 600, 1000, 743)


class ProgressDialog:
    def __init__(self):
        self.setAttribute = Mock()
        self.isVisible = Mock(return_value=True)
        self.winId = Mock(return_value=123)


def load_dock():
    package_spec = importlib.util.spec_from_file_location("test_panel", SOURCE / "__init__.py")
    package = importlib.util.module_from_spec(package_spec)
    package.win32 = Mock()
    app = Mock()
    app.activeModalWidget.return_value = app.focusWindow.return_value = None
    qt = SimpleNamespace(WidgetAttribute=SimpleNamespace(WA_ShowWithoutActivating=1))
    imports = {
        "test_panel": package,
        "aqt": SimpleNamespace(dialogs=Mock()),
        "aqt.progress": SimpleNamespace(ProgressDialog=ProgressDialog),
        "PyQt6.QtCore": SimpleNamespace(QTimer=Mock(), Qt=qt),
        "PyQt6.QtNetwork": SimpleNamespace(QLocalServer=Mock()),
        "PyQt6.QtWidgets": SimpleNamespace(QApplication=app, QLayout=Mock()),
    }
    spec = importlib.util.spec_from_file_location("test_panel.dock", SOURCE / "dock.py")
    module = importlib.util.module_from_spec(spec)
    with patch.dict(sys.modules, imports):
        spec.loader.exec_module(module)
    return module


class LifecycleTests(unittest.TestCase):
    def setUp(self):
        self.mod = load_dock()
        self.gui = self.mod.QApplication
        self.native = self.mod.win32
        self.native.main_pid.return_value = 20
        self.native.find_main.return_value = 987
        self.native.client_rect.return_value = (0, 10, 1000, 743)
        self.mod.aqt.dialogs.allClosed.return_value = True
        self.queued = []
        self.mod.QTimer.singleShot.side_effect = lambda delay, fn: self.queued.append(fn)
        with patch.dict(os.environ, DSH_ANKI_LAUNCH="test-launch"):
            self.dock = self.mod.Dock()
        d = self.dock
        d.server, d.timer = Mock(), Mock()
        self.mw = mw = d.mw = Mock()
        mw.state = "deckBrowser"
        mw.isVisible.return_value = mw.isEnabled.return_value = True
        mw.isFullScreen.return_value = mw.isMinimized.return_value = False
        mw.progress.busy.return_value = False
        mw.devicePixelRatioF.return_value = 1.0
        mw.winId.return_value = 111
        mw.progress._win = None
        d.fit = Mock()
        d.prepare = Mock(side_effect=lambda: setattr(d, "saved", {"flags": 1}))

        def restore(reason):
            d.host = d.parent = d.host_pid = d.rect = d.saved = None
            mw.isMinimized.return_value = reason in ("release", "quit")

        d.restore = Mock(side_effect=restore)

    def send(self, op="place", token=None, pid=30):
        return self.dock.command(op, 20, pid, RECT if op == "place" else token)

    def run_next(self):
        self.queued.pop(0)()

    def test_first_geometry_applied_at_profile_open_without_a_second_request(self):
        self.assertEqual(self.send(), "starting")
        self.dock.prepare.assert_not_called()
        self.dock.start()
        self.native.place.assert_called_once_with(111, 987, (610, 90, 390, 600))
        self.dock.sync_start()
        self.assertEqual(self.send(), "syncing")
        self.dock.sync_finish()
        self.assertEqual(self.send(), "ready")
        self.dock.prepare.assert_called_once()

    def test_dont_dock_after_startup_release_or_host_loss(self):
        self.send()
        self.send("release")
        self.dock.start()
        self.dock.prepare.assert_not_called()
        self.dock.opened = False
        self.send()
        self.native.main_pid.return_value = 99
        self.dock.start()
        self.dock.prepare.assert_not_called()

    def test_sync_refresh_is_deferred_until_reset_and_does_not_take_focus(self):
        self.dock.start()
        self.send()
        self.dock.sync_start()
        self.dock.sync_finish()
        self.mw.deckBrowser.refresh_if_needed.assert_not_called()
        self.mw.progress.busy.return_value = True
        self.dock.tick()
        self.mw.progress.busy.return_value = False
        self.gui.activeModalWidget.return_value = object()
        self.dock.tick()
        self.gui.activeModalWidget.return_value = None
        self.send("cover")
        self.mw.deckBrowser.refresh_if_needed.assert_not_called()
        self.send()
        self.dock.tick()
        self.mw.deckBrowser.refresh_if_needed.assert_called_once()
        self.mw.activateWindow.assert_not_called()
        self.mw.web.setFocus.assert_not_called()
        self.mw.web.eval.assert_not_called()

    def test_refresh_current_screen_only_and_forget_on_profile_close(self):
        self.dock.start()
        self.send()
        for name, controller in (("overview", self.mw.overview), ("review", self.mw.reviewer)):
            self.mw.state = name
            self.dock.sync_start()
            self.dock.tick()
            controller.refresh_if_needed.assert_not_called()
            self.dock.sync_finish()
            self.dock.tick()
            controller.refresh_if_needed.assert_called_once()
        self.mw.deckBrowser.refresh_if_needed.assert_not_called()
        self.dock.sync_start()
        self.dock.sync_finish()
        self.dock.stop()
        self.assertFalse(self.dock.refresh_pending)

    def test_only_the_active_native_sync_progress_may_be_moved(self):
        self.dock.start()
        self.dock.sync_start()
        progress = self.mw.progress
        dialog = progress._win = ProgressDialog()
        self.gui.activeModalWidget.return_value = ProgressDialog()
        self.assertEqual(self.send(), "busy")
        self.gui.activeModalWidget.return_value = object()
        self.assertEqual(self.send(), "busy")
        self.native.place.assert_not_called()
        self.gui.activeModalWidget.return_value = dialog
        self.assertEqual(self.send(), "syncing")
        self.native.center_dialog.assert_called_once_with(123, (610, 90, 390, 600))

    def test_progress_can_appear_with_dsh_focused_but_not_over_a_modal(self):
        self.dock.start()
        self.dock.sync_start()
        self.dock.sync_since -= 1
        progress = self.mw.progress
        progress._win = ProgressDialog()
        progress._win.isVisible.return_value = False
        progress._shown = 0
        self.gui.activeModalWidget.return_value = object()
        self.dock.align_progress(RECT)
        progress._showWin.assert_not_called()
        self.gui.activeModalWidget.return_value = None
        self.send()
        progress._win.setAttribute.assert_called_once_with(1, True)
        progress._showWin.assert_called_once()
        progress._show_timer.stop.assert_called_once()

    def test_quit_requires_the_actual_owner_or_matching_cold_launch(self):
        self.assertEqual(self.send("quit"), "released")
        self.assertEqual(self.send("quit", "not-my-launch"), "released")
        self.assertEqual(self.send("quit", "test-launch"), "closing")
        self.run_next()
        self.mw.close.assert_not_called()
        self.dock.start()
        self.run_next()
        self.mw.close.assert_called_once()

    def test_minimized_window_can_quit_but_restored_or_detached_cannot(self):
        self.dock.start()
        self.send()
        self.assertEqual(self.send("quit", pid=99), "released")
        self.assertEqual(self.send("release"), "released")
        self.mw.isMinimized.return_value = False
        self.assertEqual(self.send("quit"), "released")
        self.send()
        self.send("detach")
        self.assertEqual(self.send("quit"), "released")
        self.send()
        self.send("release")
        self.assertEqual(self.send("quit"), "closing")
        self.run_next()
        self.mw.close.assert_called_once()

    def test_quit_acknowledged_before_native_close_and_waits_for_sync(self):
        self.dock.start()
        self.dock.sync_start()
        self.send()
        self.assertEqual(self.send("quit"), "closing")
        self.mw.close.assert_not_called()
        self.run_next()
        self.dock.restore.assert_called_once_with("quit")
        self.dock.sync_finish()
        self.mw.progress.busy.return_value = True
        self.run_next()
        self.mw.close.assert_not_called()
        self.mw.progress.busy.return_value = False
        self.run_next()
        self.mw.close.assert_called_once()

    def test_reopening_during_sync_cancels_a_queued_shutdown(self):
        self.dock.start()
        self.dock.sync_start()
        self.send()
        self.send("quit")
        self.run_next()
        self.send()
        self.dock.sync_finish()
        self.run_next()
        self.mw.close.assert_not_called()

    def test_editor_can_cancel_quit_without_disabling_the_bridge(self):
        self.dock.start()
        self.send()
        self.mod.aqt.dialogs.allClosed.return_value = False
        self.send("quit")
        self.run_next()
        self.mw.closeAllWindows.assert_called_once()
        callback = self.mw.closeAllWindows.call_args.args[0]
        self.mw.close.assert_not_called()
        self.assertIsNone(self.dock.pending_quit)
        self.assertIsNone(self.dock.quitting_by)
        self.assertEqual(self.send(pid=32), "ready")
        callback()
        self.mw.close.assert_not_called()

    def test_editor_success_callback_closes_once_if_no_one_has_reconnected(self):
        self.dock.start()
        self.send()
        self.mod.aqt.dialogs.allClosed.return_value = False
        self.send("quit")
        self.run_next()
        callback = self.mw.closeAllWindows.call_args.args[0]
        callback()
        callback()
        self.mw.close.assert_called_once()

    def test_invisible_codex_tab_cannot_hide_or_quit_a_standalone_anki(self):
        d = self.dock
        d.launch_token = None
        d.start()
        rect = (0, 0, 600, 610, 600, 650)
        self.native.panel_visible.return_value = False
        self.assertEqual(d.command("place", 20, 30, rect, True), "waiting")
        self.assertIsNone(d.host)
        self.assertEqual(d.command("quit", 20, 30, None, True), "released")
        self.assertFalse(self.queued)
        self.mw.hide.assert_not_called()
        d.prepare.assert_not_called()
        self.native.panel_visible.return_value = True
        self.assertEqual(d.command("place", 20, 30, rect, True), "ready")

    def test_two_hosts_must_explicitly_transfer_and_stale_quit_cannot_close(self):
        d = self.dock
        d.start()
        self.send()
        rect = (0, 0, 600, 610, 600, 650)
        self.native.find_main.side_effect = lambda pid, *args: {20: 987, 40: 456}[pid]
        self.native.main_pid.side_effect = lambda hwnd: {987: 20, 456: 40}[hwnd]
        self.native.panel_visible.return_value = True

        def codex(op="place", take=False):
            return d.command(op, 40, 50, rect if op == "place" else None, True, take)

        self.assertEqual(codex(), "occupied")
        self.assertEqual(codex("detach"), "released")
        self.assertEqual(codex("quit"), "released")
        self.gui.activeModalWidget.return_value = object()
        self.assertEqual(codex(take=True), "occupied")
        self.gui.activeModalWidget.return_value = None
        self.native.panel_visible.return_value = False
        self.assertEqual(codex(take=True), "occupied")
        self.native.panel_visible.return_value = True
        self.assertEqual(codex(take=True), "ready")
        self.assertEqual((d.host, d.host_pid), (456, 50))
        for op in ("release", "cover", "detach", "quit"):
            self.assertEqual(self.send(op), "released")
        self.assertEqual(self.send(), "occupied")
        self.assertEqual(d.command("place", 20, 30, RECT, False, True), "ready")
        self.assertEqual(codex("quit"), "released")
        self.assertEqual((d.host, d.host_pid), (987, 30))
        d.prepare.assert_called_once()
        self.assertFalse(self.queued)
        d.restore.assert_not_called()

    def test_same_codex_window_different_panel_processes_have_distinct_ownership(self):
        d = self.dock
        d.start()
        rect = (0, 0, 600, 610, 600, 650)
        self.native.panel_visible.return_value = True
        self.assertEqual(d.command("place", 20, 30, rect, True), "ready")
        self.assertEqual(d.command("place", 20, 31, rect, True), "occupied")
        self.assertEqual(d.command("place", 20, 31, rect, True, True), "ready")
        self.assertEqual(d.command("quit", 20, 30, None, True), "released")
        self.assertEqual(d.command("quit", 20, 31, None, True), "closing")
        self.run_next()
        self.mw.close.assert_called_once()

    def test_tab_visibility_hides_and_restores_without_reinitializing(self):
        d = self.dock
        d.start()
        rect = (0, 0, 600, 610, 600, 650)
        self.native.panel_visible.return_value = True
        self.assertEqual(d.command("place", 20, 30, rect, True), "ready")
        self.native.panel_visible.return_value = False
        d.check_after = 0
        self.assertEqual(d.update(), "covered")
        self.mw.hide.assert_called_once()
        self.mw.isVisible.return_value = False
        self.native.panel_visible.return_value = True
        d.check_after = 0
        self.assertEqual(d.update(), "ready")
        self.mw.showNormal.assert_called_once()
        d.prepare.assert_called_once()
        self.mw.close.assert_not_called()

    def test_inactive_host_cannot_renew_or_close_another_cold_launch(self):
        d = self.dock
        self.assertEqual(self.send(), "starting")
        then = d.last
        for op in ("cover", "release", "detach", "quit"):
            self.assertEqual(self.send(op, "test-launch", 99), "released")
        self.assertEqual(d.last, then)
        self.assertEqual(d.launch_token, "test-launch")
        self.assertFalse(self.queued)
        d.last -= 15
        self.assertEqual(self.send(pid=99), "starting")
        self.assertEqual(self.send("quit", "test-launch"), "released")
        self.assertEqual(d.host_pid, 99)
        self.assertFalse(self.queued)


if __name__ == "__main__":
    unittest.main()
