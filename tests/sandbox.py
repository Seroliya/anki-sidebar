"""Create, run and inspect a disposable, offline Anki profile, using Anki's Python."""

import shutil
import sqlite3
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
BASE = Path(tempfile.gettempdir()).resolve() / "dsh-anki-review-fixture"
MARKER = BASE / ".disposable-dsh-anki"
PROFILE = "DSH 测试"
COLLECTION = BASE / PROFILE / "collection.anki2"


def create():
    from anki import lang
    from anki.collection import Collection
    from aqt.profiles import ProfileManager

    BASE.mkdir(exist_ok=False)
    MARKER.write_text("v1", encoding="ascii")
    lang.set_lang("zh_CN")
    pm = ProfileManager(BASE)
    pm.setupMeta()
    pm.meta.update(updates=False, firstRun=False, defaultLang="zh_CN")
    pm.set_update_check(False)
    pm.set_last_addon_update_check(int(time.time()))
    pm.create(PROFILE)
    pm.load(PROFILE)
    pm.profile.update(autoSync=False, syncKey=None)
    pm.save()
    pm.db.close()
    COLLECTION.parent.mkdir(exist_ok=True)
    col = Collection(str(COLLECTION))
    try:
        did = col.decks.add_normal_deck_with_name("编程复习").id
        col.decks.select(did)
        basic = col.models.current()
        for front, back in [
            ("有序数组中，二分查找的时间复杂度是多少？", r"\(O(\log n)\)<br>每次比较都将查找区间缩小一半。"),
            ("<code>git status</code> 会显示什么？", "工作区和暂存区的状态。"),
            ("队列和栈的取出顺序有什么不同？", "队列先进先出（FIFO），栈后进先出（LIFO）。"),
            ("Python 中，如何取列表的最后一个元素？", "<code>items[-1]</code>"),
            ("HTTP 304 表示什么？", "资源未修改，可以复用本地缓存。"),
            ("如何找出当前 Git 分支？", "<code>git branch --show-current</code>"),
        ]:
            note = col.new_note(basic)
            note.fields[:2] = [front, back]
            note.tags = ["dsh-sandbox"]
            col.add_note(note, did)
        print(f"Created {col.card_count()} cards in {COLLECTION}")
    finally:
        col.close()


def check_base():
    if BASE.resolve() != BASE or not MARKER.is_file() or MARKER.read_text() != "v1":
        raise SystemExit("Use 'create' to initialize the isolated fixture first.")
    if not COLLECTION.resolve().is_relative_to(BASE) or not COLLECTION.is_file():
        raise SystemExit("No disposable collection found.")


def simulate_sync(aqt, seconds):
    """Exercise Anki's native progress UI and hooks without accessing AnkiWeb."""
    from PyQt6.QtCore import QTimer, Qt
    from PyQt6.QtWidgets import QApplication

    started = time.monotonic()
    original = aqt.AnkiQt.maybe_auto_sync_on_open_close

    def startup(mw, after_sync):
        # Only the first call (profile open) is simulated. Normal shutdown
        # still uses the fixture's unmodified offline profile settings.
        aqt.AnkiQt.maybe_auto_sync_on_open_close = original
        before = time.monotonic()
        aqt.gui_hooks.sync_will_start()
        dialog = mw.progress.start(label="正在检查…（离线测试）", title="模拟同步", immediate=True)
        assert dialog is not None
        reported = set()
        last_layout = None

        def observe_layout():
            # This logger is confined to the disposable profile. It observes
            # window state only and never examines note data or the desktop.
            nonlocal last_layout
            addon = sys.modules.get("dsh_anki_sidebar")
            dock = getattr(addon, "_dock", None)
            if not dock or not dock.opened:
                return
            layout = (dock.codex, dock.rect, dock.anchored, mw.isVisible(), mw.isMinimized(),
                      mw.frameGeometry().getRect(), mw.state)
            if layout != last_layout:
                print("layout codex,rect,anchor,visible,minimized,frame,state", layout, flush=True)
                last_layout = layout
            QTimer.singleShot(250, observe_layout)

        def observe():
            elapsed = round((time.monotonic() - before) * 1000)
            area = mw.frameGeometry()
            active = QApplication.activeModalWidget()
            if mw.isVisible() and mw.isWindow() and mw.windowFlags() & Qt.WindowType.FramelessWindowHint:
                if "docked" not in reported:
                    print(f"docked sync+{elapsed}ms", area.getRect(), flush=True)
                    reported.add("docked")
                if active is dialog and dialog.isVisible() and "dialog" not in reported:
                    bounds = dialog.frameGeometry()
                    print(f"progress sync+{elapsed}ms", bounds.getRect(),
                          "inside", area.contains(bounds), flush=True)
                    reported.add("dialog")
            if len(reported) < 2 and elapsed < seconds * 1000 - 50:
                QTimer.singleShot(25, observe)

        def finish():
            mw.progress.finish()
            aqt.gui_hooks.sync_did_finish()
            mw.reset()
            after_sync(True)
            print("offline sync finished", flush=True)
            # Observe only the fixture's presentation, without clicking Anki.
            # A deferred deck refresh used to leave the inactive webview at 0.3.
            def inspect_display():
                def report(opacity):
                    print("after sync: opacity", opacity,
                          "refresh pending", mw.deckBrowser._refresh_needed,
                          "active", mw.isActiveWindow(), flush=True)

                if mw.isVisible() and mw.state == "deckBrowser" and mw.col:
                    mw.web.evalWithCallback("getComputedStyle(document.body).opacity", report)

            QTimer.singleShot(1000, inspect_display)

        print("profile ready", round((before - started) * 1000), "ms", flush=True)
        QTimer.singleShot(50, observe_layout)
        observe()
        QTimer.singleShot(seconds * 1000, finish)

    aqt.AnkiQt.maybe_auto_sync_on_open_close = startup


def run(sync_seconds=0):
    check_base()
    import aqt

    addon = BASE / "addons21" / "dsh_anki_sidebar"
    if not addon.resolve().is_relative_to(BASE):
        raise SystemExit("Unexpected addon path.")
    shutil.copytree(ROOT / "anki_addon", addon, dirs_exist_ok=True,
                    ignore=shutil.ignore_patterns("__pycache__"))
    # The normal Anki single-instance key is account-wide, including for -b.
    aqt.AnkiApp.KEY = aqt.AnkiApp.KEY + "-dsh-anki-test"
    if sync_seconds:
        simulate_sync(aqt, sync_seconds)
    aqt._run(["anki", "-b", str(BASE), "-p", PROFILE, "-l", "zh_CN"])


def inspect():
    check_base()
    db = sqlite3.connect(COLLECTION.as_uri() + "?mode=ro", uri=True, timeout=.2)
    try:
        db.create_collation("unicase", lambda a, b: (a.casefold() > b.casefold()) - (a.casefold() < b.casefold()))
        print("cards", db.execute("select count(*),sum(reps) from cards").fetchone())
        print("reviews", db.execute("select ease, count(*) from revlog group by ease").fetchall())
        print("notes", db.execute("select count(*) from notes").fetchone()[0])
        for marker in ("[DSH-QA]", "[DSH-ADD]"):
            print(marker, db.execute("select count(*) from notes where instr(flds, ?)", (marker,)).fetchone()[0])
        print("integrity", db.execute("pragma quick_check").fetchone()[0])
    except sqlite3.OperationalError as error:
        if "locked" not in str(error):
            raise
        raise SystemExit("Close the isolated Anki window first.") from error
    finally:
        db.close()


if __name__ == "__main__":
    if sys.argv[1] == "run-sync":
        run(max(1, min(90, int(sys.argv[2]) if len(sys.argv) > 2 else 12)))
    else:
        {"create": create, "run": run, "inspect": inspect}[sys.argv[1]]()
