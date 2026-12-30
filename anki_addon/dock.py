"""Local IPC and reversible, UI-thread-only window docking for Anki Desktop."""

import json
import os
import time

import aqt
from aqt.progress import ProgressDialog
from PyQt6.QtCore import QTimer, Qt
from PyQt6.QtNetwork import QLocalServer
from PyQt6.QtWidgets import QApplication, QLayout

from . import win32
from .protocol import codex_rect, pipe_name, to_screen, unpack

LEASE = 12.0


class Dock:
    def __init__(self):
        self.server = None
        self.saved = None
        self.host = None
        self.parent = None
        self.host_pid = None
        self.codex = False
        self.anchor = None
        self.anchored = False
        self.check_after = 0
        self.parked_by = None
        self.launch_token = os.environ.pop("DSH_ANKI_LAUNCH", None)
        self.pending_quit = None
        self.quitting_by = None
        self.editor_request = None
        self.opened = False
        self.syncing = False
        self.sync_since = 0.0
        self.refresh_pending = False
        self.visible = False
        self.last = 0.0
        self.rect = None
        self.timer = None
        self.sockets = set()

    def listen(self):
        if self.server is not None:
            return
        self.mw = aqt.mw
        server = QLocalServer(self.mw)
        server.setSocketOptions(QLocalServer.SocketOption.UserAccessOption)
        server.setMaxPendingConnections(6)
        server.newConnection.connect(self.accept)
        if server.listen(pipe_name()):
            self.server = server
            self.timer = QTimer(self.mw)
            self.timer.timeout.connect(self.tick)
        else:
            print("DSH Anki: local endpoint unavailable:", server.errorString())
            server.deleteLater()

    def start(self):
        self.listen()
        self.opened = True
        # Anki has just restored the user's geometry. Auto-sync starts immediately
        # after this hook. Never change geometry before the profile is ready.
        if self.rect and self.visible and not self.pending_quit:
            if time.monotonic() - self.last > LEASE or win32.main_pid(self.host) != self.parent:
                self.restore("lost")
                return
            try:
                self.place()
            except Exception as error:
                print("DSH Anki: early docking failed:", error)
                self.restore("lost")

    def sync_start(self):
        self.syncing = True
        self.sync_since = time.monotonic()

    def sync_finish(self):
        self.syncing = False
        # Anki calls reset() *after* sync_did_finish. Inactive windows then
        # dim and defer their render until focus changes. Wait for the next
        # visible frame before asking the current page to render its changes.
        self.refresh_pending = self.opened

    def refresh_after_sync(self):
        mw = self.mw
        if (self.pending_quit or not mw.col or not mw.isEnabled()
                or mw.progress.busy() or QApplication.activeModalWidget()):
            return
        self.refresh_pending = False
        page = {"deckBrowser": "deckBrowser", "overview": "overview", "review": "reviewer"}.get(mw.state)
        if page:
            # Same per-page refresh used by Anki's focus handler. Keep the
            # keyboard in DSH and let Anki decide whether a redraw is needed.
            getattr(mw, page).refresh_if_needed()

    def stop(self):
        self.opened = self.syncing = self.refresh_pending = False
        self.editor_request = None
        self.pending_quit = self.quitting_by = self.parked_by = self.launch_token = None
        if self.server is not None:
            self.server.close()
            self.server.deleteLater()
            self.server = None
        for socket in list(self.sockets):
            socket.abort()
        # This runs before Anki's final sync, saveGeometry and native shutdown.
        self.restore("shutdown")
        if self.timer is not None:
            self.timer.stop()
            self.timer.deleteLater()
            self.timer = None

    def accept(self):
        while self.server and self.server.hasPendingConnections():
            socket = self.server.nextPendingConnection()
            if socket is None:
                break
            if len(self.sockets) >= 8:
                socket.abort()
                socket.deleteLater()
                continue
            self.sockets.add(socket)
            socket.setReadBufferSize(1025)
            timeout = QTimer(socket)
            timeout.setSingleShot(True)
            timeout.timeout.connect(socket.abort)
            timeout.start(2200)
            socket.disconnected.connect(lambda s=socket: self.forget(s))
            socket.readyRead.connect(lambda s=socket: self.read(s))
            self.read(socket)

    def forget(self, socket):
        self.sockets.discard(socket)
        socket.deleteLater()

    def read(self, socket):
        if socket not in self.sockets:
            return
        if socket.bytesAvailable() > 1024:
            socket.abort()
            return
        if not socket.canReadLine():
            return
        result = "denied"
        try:
            packet = unpack(json.loads(bytes(socket.readLine(1024))))
            if packet:
                command, node, take = packet
                op, parent, pid, payload = command
                if win32.trusted_pipe(int(socket.socketDescriptor()), pid, parent, node):
                    result = self.command(op, parent, pid, payload, node is not None, take)
        except (ValueError, TypeError, UnicodeError):
            pass
        except Exception as error:
            print("DSH Anki: docking failed:", error)
            self.restore("detach")
            result = "unavailable"
        socket.write((result + "\n").encode("ascii"))
        socket.flush()
        socket.disconnectFromServer()

    def command(self, op, parent, pid, payload, codex=False, take=False):
        now = time.monotonic()
        owner = (parent, pid)
        if self.host and (now - self.last > LEASE or win32.main_pid(self.host) != self.parent):
            self.restore("lost")
        current = (self.parent, self.host_pid) if self.host else None
        if self.pending_quit and self.quitting_by != owner:
            if op != "place" or not take or QApplication.activeModalWidget():
                return "occupied" if op == "place" else "released"
        if current and owner != current:
            if op != "place":
                return "released"
            if not take or not self.opened or QApplication.activeModalWidget():
                return "occupied"
        if op == "quit":
            return self.request_quit(parent, pid, payload)
        if op != "place" and current != owner:
            return "released"
        if op == "detach":
            self.pending_quit = self.parked_by = self.launch_token = None
            self.restore("detach")
            return "detached"
        if op == "release":
            parked = self.saved and (self.parent, self.host_pid) == (parent, pid)
            self.restore("release")
            if parked and self.mw.isMinimized():
                self.parked_by = (parent, pid)
            return "released"
        if op == "cover":
            self.last = now
            self.visible = False
            self.tick()
            return "covered"
        host = self.host
        if not host or current != owner:
            host = win32.find_main(parent, (payload, pid)) if codex else win32.find_main(parent)
            if not host:
                return "unavailable"
        # Do not transfer ownership to a hidden browser tab. Activation requires
        # its own footer and an explicit click when another host owns the dock.
        if codex and current != owner and (current or not self.launch_token):
            client = win32.client_rect(host)
            if not client or not win32.panel_visible(host, client, payload, pid):
                return "occupied" if current else "waiting"
        if not self.saved and self.opened and not self.can_place():
            return "busy"
        self.pending_quit = self.quitting_by = self.parked_by = None
        self.editor_request = None
        self.last, self.host, self.codex = now, host, codex
        self.parent, self.host_pid, self.rect, self.visible = parent, pid, payload, True
        return self.place()

    def can_place(self):
        modal = QApplication.activeModalWidget()
        return (self.mw.state not in ("profileManager", "startup") and
                (not modal or self.sync_dialog(modal)) and not self.mw.isFullScreen())

    def place(self):
        if not self.opened:
            return "busy" if self.mw.state == "profileManager" else "starting"
        if not self.saved and not self.can_place():
            return "busy"
        if not self.saved:
            self.prepare()
        self.launch_token = None
        self.timer.start(45)
        return self.update()

    def sync_dialog(self, widget):
        # Never move sign-in, conflict or editing prompts, even during sync.
        return (self.syncing and isinstance(widget, ProgressDialog)
                and widget is getattr(self.mw.progress, "_win", None))

    def align_progress(self, rect):
        # Anki 25.09 defers the progress window indefinitely if the keyboard
        # stays in another application. Preserve its own 100 ms debounce and
        # dialog lifecycle, but let it appear without taking focus from DSH.
        progress = self.mw.progress
        dialog = getattr(progress, "_win", None)
        if not self.sync_dialog(dialog):
            return
        modal = QApplication.activeModalWidget()
        if modal is not None and modal is not dialog:
            return
        if not dialog.isVisible():
            timer = getattr(progress, "_show_timer", None)
            show = getattr(progress, "_showWin", None)
            if (time.monotonic() - self.sync_since < .1 or not callable(show)
                    or not timer or not timer.isActive() or getattr(progress, "_shown", True)
                    or QApplication.focusWindow() is not None):
                return
            dialog.setAttribute(Qt.WidgetAttribute.WA_ShowWithoutActivating, True)
            show()
            timer.stop()
        win32.center_dialog(int(dialog.winId()), rect)

    def request_quit(self, parent, pid, token):
        # Only close our dock, a window we minimized for that same host, or
        # the matching cold launch. Never close an unrelated standalone Anki.
        owner = (parent, pid)
        docked = self.saved and (self.parent, self.host_pid) == owner
        parked = self.parked_by == owner and self.mw.isMinimized()
        starting = (token and token == self.launch_token and not self.saved
                    and (not self.host or (self.parent, self.host_pid) == owner))
        if not (docked or parked or starting):
            return "released"
        self.parked_by = self.launch_token = None
        self.quitting_by = owner
        request = self.pending_quit = object()
        # Let read() acknowledge and disconnect before profile_will_close
        # shuts down the server and its sockets.
        QTimer.singleShot(0, lambda: self.finish_quit(request))
        return "closing"

    def finish_quit(self, request):
        if request is not self.pending_quit or self.server is None:
            return
        if not self.opened:
            if (self.mw.state == "profileManager" and not QApplication.activeModalWidget()
                    and self.mw.profileDiag.isVisible()):
                self.pending_quit = None
                self.mw.profileDiag.close()
                return
            QTimer.singleShot(100, lambda: self.finish_quit(request))
            return
        modal = QApplication.activeModalWidget()
        if self.saved and (not modal or self.sync_dialog(modal)):
            # The tab is gone. Restore the standalone geometry before close
            # so Anki saves it, keeping any open editor and its prompts visible.
            self.restore("quit" if aqt.dialogs.allClosed() else "shutdown")
        if self.syncing or self.mw.progress.busy() or modal or not self.mw.isEnabled():
            QTimer.singleShot(100, lambda: self.finish_quit(request))
            return

        self.pending_quit = self.quitting_by = None
        if aqt.dialogs.allClosed():
            self.mw.close()
        else:
            # Anki has a success callback only. "Keep editing" never calls it.
            # Retain no ownership lock while waiting. A subsequent placement
            # or profile change invalidates this particular callback.
            self.editor_request = request

            def after_editors():
                if request is self.editor_request and self.server is not None and not self.host:
                    self.editor_request = None
                    self.mw.close()

            self.mw.closeAllWindows(after_editors)

    def prepare(self):
        mw = self.mw
        attr = Qt.WidgetAttribute.WA_ShowWithoutActivating
        self.saved = dict(
            flags=mw.windowFlags(), geom=mw.saveGeometry(), minimum=mw.minimumSize(),
            constraint=mw.layout().sizeConstraint(), passive=mw.testAttribute(attr),
            zoom=[v.zoomFactor() for v in self.views()],
        )
        self.scales = (1.0, 1.0, 1.0)
        mw.setAttribute(attr, True)
        mw.hide()
        mw.setWindowState(Qt.WindowState.WindowNoState)
        mw.setWindowFlag(Qt.WindowType.FramelessWindowHint, True)
        mw.layout().setSizeConstraint(QLayout.SizeConstraint.SetNoConstraint)
        mw.setMinimumSize(0, 0)
        win32.square_corners(int(mw.winId()), True)

    def views(self):
        return self.mw.toolbarWeb, self.mw.web, self.mw.bottomWeb

    def fit(self, width):
        # Quantization avoids rebuilding the three web views on every pixel of a drag.
        def scale(logical, floor):
            return min(1.0, max(floor, int(width / logical * 20) / 20))

        # Anki 25.09 hides Edit and More at <=583 logical pixels. Retain those
        # buttons on medium panes and the four readable ratings on narrow ones.
        if self.mw.state == "deckBrowser":
            content = scale(550, .5)
        elif self.mw.state == "overview":
            content = scale(450, .62)
        else:
            content = scale(345, .8)
        bottom = scale(345, .7)
        if self.mw.state == "review":
            bottom = scale(590, .7) if width >= 413 else scale(440, .55)
        scales = (scale(335, .7), content, bottom)
        if self.scales == scales:
            return
        for view, normal, old, new in zip(self.views(), self.saved["zoom"], self.scales, scales):
            if old != new:
                view.setZoomFactor(normal * new)
        self.scales = scales
        self.mw.toolbarWeb.adjustHeightToFit()
        self.mw.bottomWeb.adjustHeightToFit()

    def tick(self):
        if not self.saved:
            return
        try:
            if time.monotonic() - self.last > LEASE or win32.main_pid(self.host) != self.parent:
                self.restore("lost")
                return
            self.update()
        except Exception as error:
            print("DSH Anki: restoring native window:", error)
            self.restore("lost")

    def update(self):
        mw = self.mw
        client = win32.client_rect(self.host) if self.visible else None
        if client and self.codex:
            now = time.monotonic()
            anchor = self.host, self.host_pid, client, self.rect
            if self.anchor != anchor or now >= self.check_after:
                self.anchored = win32.panel_visible(self.host, client, self.rect, self.host_pid)
                self.anchor, self.check_after = anchor, now + .18
            if not self.anchored:
                client = None
        if not client:
            if mw.isVisible() and not QApplication.activeModalWidget():
                mw.hide()
            return "covered"
        rect = codex_rect(self.rect, client) if self.codex else to_screen(self.rect, client)
        if not rect or rect[2] < 190 or rect[3] < 150:
            if mw.isVisible() and not QApplication.activeModalWidget():
                mw.hide()
            return "small"
        if not mw.isVisible() or mw.isMinimized():
            # Size the hidden window first to avoid painting a standalone frame.
            win32.place(int(mw.winId()), self.host, rect)
            mw.showNormal()
            win32.square_corners(int(mw.winId()), True)
        win32.place(int(mw.winId()), self.host, rect)
        self.fit(rect[2] / max(0.5, mw.devicePixelRatioF()))
        if self.syncing:
            self.align_progress(rect)
            return "syncing"
        if self.refresh_pending:
            self.refresh_after_sync()
        return "ready"

    def restore(self, reason):
        self.host = self.parent = self.host_pid = self.rect = None
        self.anchor = None
        self.codex = self.anchored = False
        self.visible = False
        if self.timer is not None:
            self.timer.stop()
        if not self.saved:
            return
        mw, saved = self.mw, self.saved
        self.saved = None
        mw.hide()
        win32.square_corners(int(mw.winId()), False)
        mw.setWindowFlags(saved["flags"])
        mw.layout().setSizeConstraint(saved["constraint"])
        mw.setMinimumSize(saved["minimum"])
        for view, normal in zip(self.views(), saved["zoom"]):
            view.setZoomFactor(normal)
        mw.restoreGeometry(saved["geom"])
        modal = QApplication.activeModalWidget()
        if reason in ("release", "quit") and (not modal or self.sync_dialog(modal)):
            mw.showMinimized()
            win32.minimize(int(mw.winId()))
        else:
            # setWindowFlags may destroy the underlying HWND. Anki needs a live
            # effectiveWinId() through profile close, even for a hidden window.
            # Let Anki itself hide the restored window after any final dialogs.
            mw.show()
        mw.setAttribute(Qt.WidgetAttribute.WA_ShowWithoutActivating, saved["passive"])
        if reason == "detach":
            mw.raise_()
            mw.activateWindow()
        if reason not in ("shutdown", "quit"):
            mw.toolbarWeb.adjustHeightToFit()
            mw.bottomWeb.adjustHeightToFit()
