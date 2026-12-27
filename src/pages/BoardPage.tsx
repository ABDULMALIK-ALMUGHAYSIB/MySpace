import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import {
  ArrowLeftRight,
  Check,
  CheckCircle2,
  CircleAlert,
  Crosshair,
  Inbox,
  ListChecks,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/context/AuthProvider";
import { useBoards } from "@/context/BoardsProvider";
import { LAST_BOARD_KEY } from "@/lib/last-board";
import type { BoardNote, NotesType, Task } from "@/lib/types";
import {
  PRIORITIES,
  PRIORITY_STYLES,
  type PriorityValue,
  STAGE_COLOR_BORDER_CLASS,
  STAGE_COLOR_SWATCH_CLASS,
  type StageColor,
  STATUSES,
  STATUS_LABELS,
  type StatusValue,
  DEFAULT_STICKY_COLOR,
  STICKY_COLORS,
  avatarColor,
  cardEdge,
  daysRemaining,
  defaultStageColor,
  forceLight,
  formatDate,
  initials,
  isOverdue,
  stickyPaper,
  stickyTilt,
} from "@/lib/task-meta";

const INPUT_CLASS =
  "w-full rounded-lg border border-[var(--g-line)] bg-[var(--g-field)] px-3 py-2 text-sm text-slate-900 outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500 dark:text-white";

// 1x1 transparent gif used to suppress the browser's own (semi-transparent) drag
// ghost so we can render a fully opaque custom preview that follows the cursor instead.
const BLANK_DRAG_IMAGE = new Image();
BLANK_DRAG_IMAGE.src =
  "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBTAA7";

// The board gives one stage ("the focus stage") about half the row width and renders its
// cards in full, while the rest stay narrow summary columns — so the stage you're actually
// working in is the one your eye lands on. Which stage that is lives in localStorage per
// board rather than in the database: it's a per-device viewing preference, not board data.
const FOCUS_STAGE_KEY = "myspace:focus-stage";

// How long the DONE stamp plays before the task actually moves. Must match the
// stamp-in animation in index.css, or the dialog closes mid-stamp.
const STAMP_MS = 1100;

const CONFETTI_COLORS = [
  "#10b981",
  "#f59e0b",
  "#4f46e5",
  "#ec4899",
  "#06b6d4",
  "#f43f5e",
  "#a855f7",
];

type ConfettiPiece = {
  dx: string;
  dy: string;
  rot: string;
  dur: string;
  del: string;
  color: string;
  round: boolean;
};

// Pieces are thrown evenly around the circle and then jittered, so a burst always
// looks balanced instead of occasionally clumping to one side.
function makeConfetti(count = 28): ConfettiPiece[] {
  return Array.from({ length: count }, (_, i) => {
    const angle = (Math.PI * 2 * i) / count + Math.random() * 0.5;
    const distance = 110 + Math.random() * 150;
    return {
      dx: `${Math.cos(angle) * distance}px`,
      dy: `${Math.sin(angle) * distance + 60}px`,
      rot: `${Math.round(Math.random() * 720 - 360)}deg`,
      dur: `${(0.8 + Math.random() * 0.5).toFixed(2)}s`,
      del: `${(Math.random() * 0.08).toFixed(3)}s`,
      color: CONFETTI_COLORS[i % CONFETTI_COLORS.length],
      round: Math.random() > 0.5,
    };
  });
}

function readFocusStage(boardId: string | undefined): StatusValue | null {
  if (!boardId) return null;
  try {
    const raw = localStorage.getItem(FOCUS_STAGE_KEY);
    if (!raw) return null;
    return (JSON.parse(raw) as Record<string, StatusValue>)[boardId] ?? null;
  } catch {
    return null;
  }
}

function writeFocusStage(boardId: string, status: StatusValue) {
  try {
    const raw = localStorage.getItem(FOCUS_STAGE_KEY);
    const map = raw ? (JSON.parse(raw) as Record<string, StatusValue>) : {};
    map[boardId] = status;
    localStorage.setItem(FOCUS_STAGE_KEY, JSON.stringify(map));
  } catch {
    // A full or disabled localStorage just means the preference doesn't persist.
  }
}

const emptyForm = {
  title: "",
  description: "",
  notesType: "note" as NotesType,
  steps: [] as string[],
  requesterName: "",
  priority: "Medium" as PriorityValue,
  status: "New" as StatusValue,
  dueDate: "",
};

export default function BoardPage() {
  const { user } = useAuth();
  const { boardId } = useParams<{ boardId: string }>();
  const { boards, renameBoard, deleteBoard } = useBoards();
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();

  const board = boards.find((b) => b.id === boardId) ?? null;
  const stages = board?.stage_order?.length ? board.stage_order : STATUSES;

  const [tasks, setTasks] = useState<Task[]>([]);
  const [loading, setLoading] = useState(true);
  const [modalTask, setModalTask] = useState<Task | "new" | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Task | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [form, setForm] = useState(emptyForm);
  const [saving, setSaving] = useState(false);
  const [editingBoardName, setEditingBoardName] = useState(false);
  const [boardNameDraft, setBoardNameDraft] = useState("");
  const [deleteBoardConfirm, setDeleteBoardConfirm] = useState(false);

  const [searchQuery, setSearchQuery] = useState("");
  const [filterRequester, setFilterRequester] = useState("");
  const [filterPriority, setFilterPriority] = useState("");
  const [sortByDue, setSortByDue] = useState(false);
  const [dragOverStatus, setDragOverStatus] = useState<StatusValue | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragPos, setDragPos] = useState<{ x: number; y: number } | null>(null);
  const [dropIndicator, setDropIndicator] = useState<{ taskId: string; edge: "above" | "below" } | null>(
    null
  );
  const [viewTask, setViewTask] = useState<Task | null>(null);
  const [moveTarget, setMoveTarget] = useState<Task | null>(null);
  const [focusStagePref, setFocusStagePref] = useState<StatusValue | null>(() =>
    readFocusStage(boardId)
  );
  const [notes, setNotes] = useState<BoardNote[]>([]);
  // False until the board_notes table exists — the column then explains what to run
  // instead of sitting there empty and broken.
  const [notesTableReady, setNotesTableReady] = useState(true);
  const [noteDraft, setNoteDraft] = useState<BoardNote | "new" | null>(null);
  const [noteForm, setNoteForm] = useState({ title: "", body: "", color: DEFAULT_STICKY_COLOR });
  const [savingNote, setSavingNote] = useState(false);
  const [deleteNoteTarget, setDeleteNoteTarget] = useState<BoardNote | null>(null);
  const [stampingId, setStampingId] = useState<string | null>(null);
  const [confetti, setConfetti] = useState<ConfettiPiece[]>([]);
  const stampTimer = useRef<number | null>(null);
  const dragGrabOffset = useRef({ x: 24, y: 16 });
  const dragPosRef = useRef<{ x: number; y: number } | null>(null);

  function updateDragPos(pos: { x: number; y: number } | null) {
    dragPosRef.current = pos;
    setDragPos(pos);
  }

  // Auto-scroll the page while dragging a card near the top/bottom edge of the
  // scrollable content area, so you can drag into a part of a long column that's
  // currently scrolled out of view instead of having to drop, scroll, and re-drag.
  useEffect(() => {
    if (!draggingId) return;
    const scrollEl = document.getElementById("app-scroll-container");
    if (!scrollEl) return;

    const edge = 90;
    const maxSpeed = 16;
    let raf: number;

    function tick() {
      const pos = dragPosRef.current;
      if (pos) {
        const rect = scrollEl!.getBoundingClientRect();
        if (pos.y < rect.top + edge) {
          const intensity = (rect.top + edge - pos.y) / edge;
          scrollEl!.scrollTop -= maxSpeed * Math.min(1, intensity);
        } else if (pos.y > rect.bottom - edge) {
          const intensity = (pos.y - (rect.bottom - edge)) / edge;
          scrollEl!.scrollTop += maxSpeed * Math.min(1, intensity);
        }
      }
      raf = requestAnimationFrame(tick);
    }

    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [draggingId]);

  useEffect(() => {
    if (!boardId) return;
    localStorage.setItem(LAST_BOARD_KEY, boardId);
    setFocusStagePref(readFocusStage(boardId));
  }, [boardId]);

  useEffect(() => {
    if (!boardId) return;
    setLoading(true);
    supabase
      .from("tasks")
      .select("*")
      .eq("board_id", boardId)
      .order("position", { ascending: true })
      .then(({ data }) => {
        setTasks(data ?? []);
        setLoading(false);
      });
  }, [boardId]);

  useEffect(() => {
    if (!boardId) return;
    let active = true;
    supabase
      .from("board_notes")
      .select("*")
      .eq("board_id", boardId)
      .then(({ data, error }) => {
        if (!active) return;
        setNotesTableReady(!error);
        setNotes(data ?? []);
      });
    return () => {
      active = false;
    };
  }, [boardId]);

  useEffect(() => {
    if (searchParams.get("new") === "1") {
      openNew();
      setSearchParams({}, { replace: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams]);

  function startRenameBoard() {
    if (!board) return;
    setBoardNameDraft(board.name);
    setEditingBoardName(true);
  }

  async function saveRenameBoard() {
    const name = boardNameDraft.trim();
    if (name && board && name !== board.name) {
      await renameBoard(board.id, name);
    }
    setEditingBoardName(false);
  }

  function stageLabel(status: StatusValue) {
    return board?.stage_labels?.[status] || STATUS_LABELS[status];
  }

  function stageColorClass(status: StatusValue) {
    const color = (board?.stage_colors?.[status] as StageColor) || defaultStageColor(status);
    return STAGE_COLOR_BORDER_CLASS[color];
  }

  function stageSwatchClass(status: StatusValue) {
    const color = (board?.stage_colors?.[status] as StageColor) || defaultStageColor(status);
    return STAGE_COLOR_SWATCH_CLASS[color];
  }

  // Pinned notes float to the top; the rest keep their insertion order.
  const sortedNotes = useMemo(
    () =>
      [...notes].sort((a, b) => {
        if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
        return a.position - b.position;
      }),
    [notes]
  );

  function openNewNote() {
    setNoteForm({ title: "", body: "", color: DEFAULT_STICKY_COLOR });
    setNoteDraft("new");
  }

  function openEditNote(n: BoardNote) {
    setNoteForm({ title: n.title, body: n.body, color: n.color || DEFAULT_STICKY_COLOR });
    setNoteDraft(n);
  }

  async function saveNote() {
    if (!user || !boardId || !noteDraft) return;
    const title = noteForm.title.trim();
    const body = noteForm.body.trim();
    if (!title && !body) return;
    setSavingNote(true);

    if (noteDraft === "new") {
      const position = notes.length ? Math.max(...notes.map((n) => n.position)) + 1000 : 1000;
      const { data, error } = await supabase
        .from("board_notes")
        .insert({ title, body, color: noteForm.color, board_id: boardId, user_id: user.id, position })
        .select()
        .single();
      if (data) setNotes((prev) => [...prev, data]);
      else if (error) toast.error("Couldn't save the note");
    } else {
      const { data, error } = await supabase
        .from("board_notes")
        .update({ title, body, color: noteForm.color })
        .eq("id", noteDraft.id)
        .select()
        .single();
      if (data) setNotes((prev) => prev.map((n) => (n.id === data.id ? data : n)));
      else if (error) toast.error("Couldn't save the note");
    }

    setSavingNote(false);
    setNoteDraft(null);
  }

  async function toggleNotePin(n: BoardNote) {
    setNotes((prev) => prev.map((x) => (x.id === n.id ? { ...x, pinned: !x.pinned } : x)));
    await supabase.from("board_notes").update({ pinned: !n.pinned }).eq("id", n.id);
  }

  async function confirmDeleteNote() {
    const n = deleteNoteTarget;
    if (!n) return;
    setNotes((prev) => prev.filter((x) => x.id !== n.id));
    setDeleteNoteTarget(null);
    setNoteDraft(null);
    const { error } = await supabase.from("board_notes").delete().eq("id", n.id);
    if (error) {
      toast.error("Couldn't delete the note");
      setNotes((prev) => [...prev, n]);
    }
  }

  function chooseFocusStage(status: StatusValue) {
    if (!boardId) return;
    writeFocusStage(boardId, status);
    setFocusStagePref(status);
  }

  const requesterOptions = useMemo(
    () =>
      Array.from(
        new Set(tasks.map((t) => t.requester_name).filter((n): n is string => !!n))
      ).sort((a, b) => a.localeCompare(b)),
    [tasks]
  );

  function openNew() {
    setForm(emptyForm);
    setModalTask("new");
  }

  function openEdit(t: Task) {
    setForm({
      title: t.title,
      description: t.description ?? "",
      notesType: t.notes_type ?? "note",
      steps: t.steps?.length ? t.steps : [],
      requesterName: t.requester_name ?? "",
      priority: t.priority,
      status: t.status,
      dueDate: t.due_date ? t.due_date.slice(0, 10) : "",
    });
    setModalTask(t);
  }

  function setNotesType(notesType: NotesType) {
    setForm((f) => ({
      ...f,
      notesType,
      steps: notesType === "steps" && f.steps.length === 0 ? [""] : f.steps,
    }));
  }

  function updateStep(index: number, value: string) {
    setForm((f) => ({ ...f, steps: f.steps.map((s, i) => (i === index ? value : s)) }));
  }

  function addStep() {
    setForm((f) => ({ ...f, steps: [...f.steps, ""] }));
  }

  function removeStep(index: number) {
    setForm((f) => ({ ...f, steps: f.steps.filter((_, i) => i !== index) }));
  }

  async function handleSave() {
    if (!form.title.trim() || !user || !boardId) return;
    setSaving(true);

    const payload = {
      title: form.title,
      description: form.notesType === "note" ? form.description || null : null,
      notes_type: form.notesType,
      steps:
        form.notesType === "steps" ? form.steps.map((s) => s.trim()).filter(Boolean) : [],
      requester_name: form.requesterName || null,
      priority: form.priority,
      status: form.status,
      due_date: form.dueDate || null,
      board_id: boardId,
    };

    if (modalTask === "new") {
      const columnTasks = tasks.filter((t) => t.status === form.status);
      const position = columnTasks.length
        ? Math.min(...columnTasks.map((t) => t.position)) - 1000
        : 1000;
      const { data, error } = await supabase
        .from("tasks")
        .insert({ ...payload, user_id: user.id, position })
        .select()
        .single();
      if (data) {
        setTasks((prev) => [...prev, data]);
        toast.success("Task created");
      } else if (error) {
        toast.error("Couldn't create task");
      }
    } else if (modalTask) {
      const { data, error } = await supabase
        .from("tasks")
        .update(payload)
        .eq("id", modalTask.id)
        .select()
        .single();
      if (data) {
        setTasks((prev) => prev.map((t) => (t.id === data.id ? data : t)));
        toast.success("Task updated");
      } else if (error) {
        toast.error("Couldn't update task");
      }
    }

    setSaving(false);
    setModalTask(null);
  }

  function handleDelete(t: Task) {
    setDeleteTarget(t);
  }

  async function confirmDeleteBoard() {
    if (!board) return;
    await deleteBoard(board.id);
    setDeleteBoardConfirm(false);
    toast.success(`"${board.name}" board deleted`);
    navigate("/board", { replace: true });
  }

  async function confirmDelete() {
    if (!deleteTarget) return;
    const t = deleteTarget;
    setDeleting(true);
    const { error } = await supabase.from("tasks").delete().eq("id", t.id);
    setDeleting(false);
    setDeleteTarget(null);
    if (error) {
      toast.error("Couldn't delete task");
      return;
    }
    setTasks((prev) => prev.filter((x) => x.id !== t.id));
    toast.success(`"${t.title}" deleted`);
  }

  async function moveTask(taskId: string, status: StatusValue, position: number) {
    setTasks((prev) => prev.map((x) => (x.id === taskId ? { ...x, status, position } : x)));
    await supabase.from("tasks").update({ status, position }).eq("id", taskId);
  }

  function getTargetColumnTasks(status: StatusValue, excludeId: string) {
    return filtered
      .filter((t) => t.status === status && t.id !== excludeId)
      .sort((a, b) => a.position - b.position);
  }

  // Leaving the board mid-stamp would otherwise fire the move against a page that
  // has already unmounted.
  useEffect(() => {
    return () => {
      if (stampTimer.current) window.clearTimeout(stampTimer.current);
    };
  }, []);

  // Stamps and throws confetti across the open task dialog, then moves the task and
  // closes. Living in the dialog rather than on the card is deliberate: finishing a
  // task should take a deliberate open-then-confirm, not one stray click on the board.
  function completeTask(t: Task, doneStatus: StatusValue) {
    if (stampingId) return;
    setConfetti(makeConfetti());
    setStampingId(t.id);

    const from = { status: t.status, position: t.position };
    stampTimer.current = window.setTimeout(() => {
      const columnTasks = getTargetColumnTasks(doneStatus, t.id);
      const position = columnTasks.length
        ? columnTasks[columnTasks.length - 1].position + 1000
        : 1000;
      moveTask(t.id, doneStatus, position);
      setStampingId(null);
      setConfetti([]);
      setViewTask(null);
      stampTimer.current = null;
      toast.success(`"${t.title}" done`, {
        action: {
          label: "Undo",
          onClick: () => moveTask(t.id, from.status, from.position),
        },
      });
    }, STAMP_MS);
  }

  function handleQuickMove(status: StatusValue) {
    if (!moveTarget || status === moveTarget.status) return;
    const columnTasks = getTargetColumnTasks(status, moveTarget.id);
    const newPosition = columnTasks.length ? columnTasks[columnTasks.length - 1].position + 1000 : 1000;
    moveTask(moveTarget.id, status, newPosition);
    setMoveTarget(null);
  }

  function resetDragState() {
    setDragOverStatus(null);
    setDropIndicator(null);
    // Don't rely solely on the source card's dragend: if the drop moves the task to a
    // different column, React unmounts that card before dragend can fire on it, which
    // would otherwise leave the floating preview and placeholder stuck on screen.
    setDraggingId(null);
    updateDragPos(null);
  }

  function handleCardDrop(status: StatusValue, targetTask: Task, e: React.DragEvent) {
    e.preventDefault();
    e.stopPropagation();
    const taskId = e.dataTransfer.getData("text/plain");
    resetDragState();
    if (!taskId || taskId === targetTask.id) return;

    const rect = e.currentTarget.getBoundingClientRect();
    const edge: "above" | "below" = e.clientY - rect.top < rect.height / 2 ? "above" : "below";
    const columnTasks = getTargetColumnTasks(status, taskId);
    const idx = columnTasks.findIndex((t) => t.id === targetTask.id);
    const prev = edge === "above" ? columnTasks[idx - 1] : columnTasks[idx];
    const next = edge === "above" ? columnTasks[idx] : columnTasks[idx + 1];
    const newPosition =
      prev && next
        ? (prev.position + next.position) / 2
        : prev
          ? prev.position + 1000
          : next
            ? next.position - 1000
            : 1000;
    moveTask(taskId, status, newPosition);
  }

  function handleColumnDrop(status: StatusValue, e: React.DragEvent) {
    e.preventDefault();
    const taskId = e.dataTransfer.getData("text/plain");
    resetDragState();
    if (!taskId) return;

    const columnTasks = getTargetColumnTasks(status, taskId);
    const newPosition = columnTasks.length ? columnTasks[columnTasks.length - 1].position + 1000 : 1000;
    moveTask(taskId, status, newPosition);
  }

  const filtered = useMemo(() => {
    let result = tasks;
    const q = searchQuery.trim().toLowerCase();
    if (q) {
      result = result.filter(
        (t) =>
          t.title.toLowerCase().includes(q) ||
          (t.description?.toLowerCase().includes(q) ?? false) ||
          t.steps.some((s) => s.toLowerCase().includes(q))
      );
    }
    if (filterRequester) result = result.filter((t) => t.requester_name === filterRequester);
    if (filterPriority) result = result.filter((t) => t.priority === filterPriority);
    if (sortByDue) {
      result = [...result].sort((a, b) => {
        if (!a.due_date) return 1;
        if (!b.due_date) return -1;
        return new Date(a.due_date).getTime() - new Date(b.due_date).getTime();
      });
    }
    return result;
  }, [tasks, searchQuery, filterRequester, filterPriority, sortByDue]);

  const columns = stages.map((status) => {
    const colTasks = filtered.filter((t) => t.status === status);
    if (!sortByDue) colTasks.sort((a, b) => a.position - b.position);
    return { status, tasks: colTasks };
  });
  // Up to 4 stages fit the row width-wise (fluid, no horizontal scroll). Past that,
  // columns get a fixed width and the row scrolls horizontally instead of wrapping.
  // Either way, each column scrolls vertically within itself once it has many tasks.
  const manyColumns = columns.length > 4;

  // The widened column. Falls back to the built-in "In Progress" stage, then to the
  // second stage, since a board's first stage is almost always the untouched inbox.
  const focusStatus =
    focusStagePref && stages.includes(focusStagePref)
      ? focusStagePref
      : stages.includes("InProgress")
        ? "InProgress"
        : (stages[1] ?? stages[0] ?? null);

  // The built-in "Done" stage shrinks further than the other summary columns — it's
  // there for reassurance, not for reading.
  const railStatus = stages.includes("Done") && focusStatus !== "Done" ? "Done" : null;

  // Where "Mark done" sends a task. Boards that renamed or dropped the built-in Done
  // stage fall back to their last stage, which is what a final stage means anyway.
  const doneStatus = stages.includes("Done") ? "Done" : (stages[stages.length - 1] ?? null);

  function columnWidthClass(status: StatusValue) {
    const isFocus = status === focusStatus;
    const isRail = status === railStatus;
    if (manyColumns) {
      if (isFocus) return "md:w-[25rem] md:shrink-0";
      if (isRail) return "md:w-32 md:shrink-0";
      return "md:w-44 md:shrink-0";
    }
    if (isFocus) return "md:min-w-0 md:flex-[2.3]";
    if (isRail) return "md:w-28 md:shrink-0";
    return "md:w-36 md:shrink-0";
  }

  const draggingTask = tasks.find((t) => t.id === draggingId) ?? null;

  return (
    <div className="flex h-full flex-col gap-6">
      <div>
        {editingBoardName ? (
          <div className="flex items-center gap-2">
            <input
              autoFocus
              value={boardNameDraft}
              onChange={(e) => setBoardNameDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") saveRenameBoard();
                if (e.key === "Escape") setEditingBoardName(false);
              }}
              className="rounded-lg border border-[var(--g-line)] bg-[var(--g-panel)] px-2 py-1 text-2xl font-semibold text-slate-900 outline-none focus:border-blue-500 dark:text-white"
            />
            <button
              onClick={saveRenameBoard}
              className="rounded-lg p-1.5 text-emerald-600 hover:bg-emerald-50 dark:hover:bg-emerald-500/10"
            >
              <Check size={18} />
            </button>
            <button
              onClick={() => setEditingBoardName(false)}
              className="rounded-lg p-1.5 text-slate-400 hover:bg-[var(--g-hover)]"
            >
              <X size={18} />
            </button>
          </div>
        ) : (
          <div className="group flex items-center gap-2">
            <h1 className="text-2xl font-semibold text-slate-900 dark:text-white">
              {board?.name ?? "Board"}
            </h1>
            <button
              onClick={startRenameBoard}
              className="rounded-lg p-1.5 text-slate-300 opacity-0 hover:bg-[var(--g-hover)] hover:text-slate-600 group-hover:opacity-100 dark:hover:text-slate-300"
              title="Rename board"
            >
              <Pencil size={15} />
            </button>
            <button
              onClick={() => setDeleteBoardConfirm(true)}
              className="rounded-lg p-1.5 text-slate-300 opacity-0 hover:bg-red-50 hover:text-red-600 group-hover:opacity-100 dark:hover:bg-red-500/10 dark:hover:text-red-400"
              title="Delete board"
            >
              <Trash2 size={15} />
            </button>
          </div>
        )}
        <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
          Track every task from request to done.
        </p>
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-5">
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative">
            <Search
              size={15}
              className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400"
            />
            <input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search tasks..."
              className="w-48 rounded-lg border border-[var(--g-line)] bg-[var(--g-panel)] py-2 pl-9 pr-8 text-sm text-slate-700 outline-none focus:border-blue-500 dark:text-slate-200"
            />
            {searchQuery && (
              <button
                onClick={() => setSearchQuery("")}
                className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
              >
                <X size={14} />
              </button>
            )}
          </div>

          <button
            onClick={openNew}
            className="flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
          >
            <Plus size={16} />
            Add New Task
          </button>

          <select
            value={filterRequester}
            onChange={(e) => setFilterRequester(e.target.value)}
            className="rounded-lg border border-[var(--g-line)] bg-[var(--g-panel)] px-3 py-2 text-sm text-slate-700 outline-none focus:border-blue-500 dark:text-slate-200"
          >
            <option value="">All requesters</option>
            {requesterOptions.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>

          <select
            value={filterPriority}
            onChange={(e) => setFilterPriority(e.target.value)}
            className="rounded-lg border border-[var(--g-line)] bg-[var(--g-panel)] px-3 py-2 text-sm text-slate-700 outline-none focus:border-blue-500 dark:text-slate-200"
          >
            <option value="">All priorities</option>
            {PRIORITIES.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>

          <button
            onClick={() => setSortByDue((v) => !v)}
            className={`rounded-lg border px-3 py-2 text-sm font-medium ${
              sortByDue
                ? "border-blue-600 bg-blue-50 text-blue-700 dark:border-blue-500 dark:bg-blue-500/10 dark:text-blue-400"
                : "border-[var(--g-line)] bg-[var(--g-panel)] text-slate-700 dark:text-slate-200"
            }`}
          >
            Sort by due date
          </button>
        </div>

        {loading ? (
          <div className="flex flex-col gap-4 md:flex-row">
            {STATUSES.map((status) => (
              <div key={status} className="flex flex-col gap-3 md:flex-1">
                <div className="h-4 w-20 animate-pulse rounded bg-[var(--g-skeleton)]" />
                <div className="flex flex-col gap-3 rounded-2xl bg-[var(--g-column)] p-3">
                  {Array.from({ length: 2 }).map((_, i) => (
                    <div
                      key={i}
                      className="h-24 animate-pulse rounded-xl bg-[var(--g-panel)]"
                    />
                  ))}
                </div>
              </div>
            ))}
          </div>
        ) : (
          // Below md, columns stack and the page scrolls normally — a fixed-height,
          // internally-scrolling board doesn't make sense on a narrow phone screen.
          // At md+, this row (and each column inside it) is height-bounded by the flex
          // chain above, via plain flexbox rather than CSS grid: grid rows auto-size to
          // their tallest column's content and ignore that bound entirely, which is what
          // broke the vertical per-column scroll on boards with 4 or fewer stages.
          <div
            className={
              manyColumns
                ? "thin-scrollbar flex flex-col gap-4 md:min-h-0 md:flex-1 md:flex-row md:overflow-x-auto md:pb-2"
                : "flex flex-col gap-4 md:min-h-0 md:flex-1 md:flex-row"
            }
          >
            {/* Stages take even order slots so the Notes column can claim the odd slot
                right after the focus stage without being pushed to the end. */}
            {columns.map((col, colIndex) => (
              <div
                key={col.status}
                style={{ order: colIndex * 2 }}
                className={`flex flex-col gap-3 md:h-full ${columnWidthClass(col.status)}`}
              >
                <div className="group/head flex items-center gap-2 px-1">
                  {/* A summary column's dot is hollow — only the focus stage gets a filled one. */}
                  <span
                    className={`h-2 w-2 shrink-0 rounded-sm ${
                      col.status === focusStatus
                        ? stageSwatchClass(col.status)
                        : "ring-[1.5px] ring-inset ring-slate-300 dark:ring-slate-600"
                    }`}
                  />
                  <h3
                    className={`font-semibold ${
                      col.status === focusStatus
                        ? "text-[15px] text-slate-900 dark:text-white"
                        : "text-xs font-medium text-slate-400 dark:text-slate-500"
                    }`}
                  >
                    {stageLabel(col.status)}
                  </h3>
                  <span className="text-[11px] font-medium tabular-nums text-slate-400 dark:text-slate-600">
                    {col.tasks.length}
                  </span>
                  {col.status !== focusStatus && (
                    <button
                      onClick={() => chooseFocusStage(col.status)}
                      title={`Focus on ${stageLabel(col.status)}`}
                      className="ml-auto rounded p-1 text-slate-300 opacity-0 hover:bg-[var(--g-hover)] hover:text-slate-600 focus-visible:opacity-100 group-hover/head:opacity-100 dark:text-slate-600 dark:hover:text-slate-300"
                    >
                      <Crosshair size={13} />
                    </button>
                  )}
                </div>

                <div
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDragOverStatus(col.status);
                    // Only clear the per-card insertion indicator when hovering the column's
                    // own empty space — a bubbled dragover from a card already set it for us.
                    if (e.target === e.currentTarget) setDropIndicator(null);
                  }}
                  onDragLeave={() => setDragOverStatus((s) => (s === col.status ? null : s))}
                  onDrop={(e) => handleColumnDrop(col.status, e)}
                  // Only the focus stage gets a real surface. The summary columns sit
                  // straight on the page with no fill, so nothing competes with it.
                  className={`thin-scrollbar flex flex-col rounded-2xl transition-colors md:min-h-0 md:flex-1 md:overflow-y-auto ${
                    col.status === focusStatus
                      ? `gap-2.5 border-t-4 bg-[var(--g-column)] p-3 ${stageColorClass(col.status)}`
                      : "gap-1.5 p-1"
                  } ${
                    dragOverStatus === col.status
                      ? "bg-blue-50 ring-2 ring-blue-300 dark:bg-blue-500/10 dark:ring-blue-500/40"
                      : ""
                  }`}
                >
                  {col.tasks.length === 0 && (
                    <div className="flex flex-col items-center gap-1.5 py-5 text-center">
                      <Inbox size={16} className="text-slate-300 dark:text-slate-700" />
                      <p className="text-[11px] text-slate-400 dark:text-slate-600">No tasks</p>
                    </div>
                  )}
                  {col.tasks.map((t) => {
                    const overdueFlag = isOverdue(t.due_date, t.status);
                    const remaining = daysRemaining(t.due_date, t.status);
                    const steps = t.steps ?? [];
                    const isDragging = draggingId === t.id;
                    const indicator =
                      dropIndicator?.taskId === t.id ? dropIndicator.edge : null;
                    // Three densities: the focus column shows the task in full, the
                    // summary columns show a title and whatever is urgent about it, and
                    // the Done rail shows a single dimmed line.
                    const isFocusCard = col.status === focusStatus;
                    const isRailCard = col.status === railStatus;
                    // Every card carries a coloured edge: red when overdue, otherwise the
                    // requester's own colour — the same hue as their avatar.
                    const accentClass = cardEdge({
                      id: t.id,
                      requesterName: t.requester_name,
                      dueDate: t.due_date,
                      status: t.status,
                    });
                    return (
                      <div key={t.id} className="contents">
                        {indicator === "above" && (
                          <div className="h-0.5 shrink-0 rounded-full bg-blue-500" />
                        )}
                        <div
                          draggable
                          onDragStart={(e) => {
                            e.dataTransfer.setData("text/plain", t.id);
                            e.dataTransfer.effectAllowed = "move";
                            e.dataTransfer.setDragImage(BLANK_DRAG_IMAGE, 0, 0);
                            const rect = e.currentTarget.getBoundingClientRect();
                            // Clamp to the floating preview's own size (w-64, ~80px tall) so the
                            // spot you grabbed stays under the cursor instead of trailing off.
                            dragGrabOffset.current = {
                              x: Math.min(e.clientX - rect.left, 220),
                              y: Math.min(e.clientY - rect.top, 60),
                            };
                            setDraggingId(t.id);
                            updateDragPos({ x: e.clientX, y: e.clientY });
                          }}
                          onDrag={(e) => {
                            if (e.clientX === 0 && e.clientY === 0) return;
                            updateDragPos({ x: e.clientX, y: e.clientY });
                          }}
                          onDragEnd={() => {
                            setDraggingId(null);
                            updateDragPos(null);
                            setDropIndicator(null);
                          }}
                          onDragOver={(e) => {
                            e.preventDefault();
                            const rect = e.currentTarget.getBoundingClientRect();
                            const edge: "above" | "below" =
                              e.clientY - rect.top < rect.height / 2 ? "above" : "below";
                            setDropIndicator({ taskId: t.id, edge });
                          }}
                          onDrop={(e) => handleCardDrop(col.status, t, e)}
                          // White paper is reserved for the focus stage. A task anywhere
                          // else is a ghost: an outline and quiet text, no fill — otherwise
                          // a full Done column still out-shouts the work in hand.
                          // The coloured edge runs down every card. On the focus column
                          // it's a thick bar on white paper; on the summary columns it's
                          // the one piece of colour an otherwise unfilled card keeps.
                          className={`group/card rounded-2xl transition-all active:cursor-grabbing ${
                            isDragging
                              // The gap the card left behind: no fill at all, so it
                              // reads as a hole in the column on any ground.
                              ? "cursor-grabbing border-2 border-dashed border-[var(--g-line)] bg-transparent p-3"
                              : isFocusCard
                                ? `cursor-grab border-l-[5px] bg-white p-3.5 shadow-sm ring-1 ring-slate-200 hover:-translate-y-0.5 hover:shadow-md hover:ring-slate-300 ${accentClass}`
                                // No coloured edge out here on purpose: a wall of stripes
                                // down the quiet columns is exactly the noise the focus
                                // column is meant to cut through. Urgency rides the dot.
                                : `cursor-grab border border-slate-200 px-2.5 py-2 hover:border-slate-300 dark:border-slate-700/80 dark:hover:border-slate-600 ${
                                    isRailCard ? "border-dashed opacity-60 hover:opacity-100" : ""
                                  }`
                          }`}
                        >
                        <div
                          className={`flex flex-col ${isFocusCard ? "gap-2.5" : "gap-1.5"} ${
                            isDragging ? "invisible" : ""
                          }`}
                        >
                          <div className="flex items-start justify-between gap-2">
                            {/* Out here the dot is the only colour on the card, so it has to
                                carry both signals — nothing else marks an overdue task. */}
                            {!isFocusCard && (overdueFlag || t.priority === "High") && (
                              <span
                                className={`mt-[5px] h-1.5 w-1.5 shrink-0 rounded-full ${
                                  overdueFlag ? "bg-red-500" : "bg-amber-500"
                                }`}
                              />
                            )}
                            <p
                              className={`min-w-0 flex-1 leading-snug ${
                                isFocusCard
                                  ? "text-[15px] font-medium text-slate-900"
                                  : "text-[12px] text-slate-600 dark:text-slate-400"
                              } ${isRailCard ? "truncate" : "line-clamp-2"}`}
                            >
                              {t.title}
                            </p>
                            {/* Hidden until you reach for the card — on touch there's no
                                hover, so they stay visible below md. */}
                            <div className="flex shrink-0 gap-0.5 opacity-100 transition-opacity md:opacity-0 md:group-hover/card:opacity-100 md:group-focus-within/card:opacity-100">
                              <button
                                onClick={() => setMoveTarget(t)}
                                title="Move to another stage"
                                className="rounded p-1 text-slate-400 hover:bg-[var(--g-hover)] hover:text-slate-700 md:hidden"
                              >
                                <ArrowLeftRight size={13} />
                              </button>
                              <button
                                onClick={() => setViewTask(t)}
                                title="Open task"
                                className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                              >
                                <CircleAlert size={13} />
                              </button>
                              <button
                                onClick={() => handleDelete(t)}
                                title="Delete task"
                                className="rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600"
                              >
                                <Trash2 size={13} />
                              </button>
                            </div>
                          </div>

                          {/* Only the focus column spends space on the details — that's the
                              whole point of it being the wide one. */}
                          {isFocusCard &&
                            (t.notes_type === "steps" && steps.length > 0 ? (
                              <ul className="flex flex-col gap-1">
                                {steps.slice(0, 4).map((s, i) => (
                                  <li
                                    key={i}
                                    className="flex items-start gap-2 text-xs text-slate-500"
                                  >
                                    <span className="mt-[5px] h-1.5 w-1.5 shrink-0 rounded-full bg-slate-300" />
                                    <span className="line-clamp-1">{s}</span>
                                  </li>
                                ))}
                                {steps.length > 4 && (
                                  <li className="pl-3.5 text-xs text-slate-400">
                                    +{steps.length - 4} more
                                  </li>
                                )}
                              </ul>
                            ) : (
                              t.description && (
                                <p className="line-clamp-3 text-xs leading-relaxed text-slate-500">
                                  {t.description}
                                </p>
                              )
                            ))}

                          {/* One line of metadata, and only for what the task actually has. */}
                          {!isRailCard && (
                            <div
                              className={`flex flex-wrap items-center gap-x-3 gap-y-1.5 ${
                                isFocusCard ? "border-t border-slate-100 pt-2.5" : ""
                              }`}
                            >
                              {t.due_date && (
                                <span
                                  className={`font-medium tabular-nums ${
                                    isFocusCard ? "text-[11px]" : "text-[10px]"
                                  } ${
                                    overdueFlag
                                      ? "text-red-600 dark:text-red-400"
                                      : isFocusCard
                                        ? "text-slate-500"
                                        : "text-slate-400 dark:text-slate-500"
                                  }`}
                                >
                                  {overdueFlag
                                    ? `Overdue · ${formatDate(t.due_date)}`
                                    : (remaining ?? `Due ${formatDate(t.due_date)}`)}
                                </span>
                              )}
                              {isFocusCard && t.notes_type === "steps" && steps.length > 0 && (
                                <span className="flex items-center gap-1 text-[11px] font-medium tabular-nums text-slate-500">
                                  <ListChecks size={12} />
                                  {steps.length} steps
                                </span>
                              )}
                              {/* The ghost card already carries priority in its dot. */}
                              {isFocusCard && t.priority === "High" && !overdueFlag && (
                                <span
                                  className={`rounded-full border px-1.5 py-px text-[10px] font-semibold uppercase tracking-wide ${forceLight(
                                    PRIORITY_STYLES.High
                                  )}`}
                                >
                                  High
                                </span>
                              )}
                              {t.requester_name && (
                                <span className="ml-auto flex items-center gap-1.5">
                                  <span
                                    className={`flex items-center justify-center rounded-full font-semibold text-white ${
                                      isFocusCard ? "h-5 w-5 text-[9px]" : "h-4 w-4 text-[8px] opacity-80"
                                    } ${avatarColor(t.requester_name)}`}
                                  >
                                    {initials(t.requester_name)}
                                  </span>
                                  {isFocusCard && (
                                    <span className="text-[11px] text-slate-500">
                                      {t.requester_name}
                                    </span>
                                  )}
                                </span>
                              )}
                            </div>
                          )}
                        </div>
                        </div>
                        {indicator === "below" && (
                          <div className="h-0.5 shrink-0 rounded-full bg-blue-500" />
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}

            {/* The Notes column. Rendered after the stages but ordered next to the focus
                column, since the two things that matter — what you're doing and what you
                must remember — belong side by side. */}
            <div
              style={{ order: columns.findIndex((c) => c.status === focusStatus) * 2 + 1 }}
              className={`flex flex-col gap-3 md:h-full ${
                manyColumns ? "md:w-64 md:shrink-0" : "md:w-60 md:shrink-0"
              }`}
            >
              <div className="flex items-center gap-2 px-1">
                <span className="h-2 w-2 shrink-0 rounded-sm bg-amber-400" />
                <h3 className="text-[15px] font-semibold text-slate-900 dark:text-white">Notes</h3>
                <span className="text-[11px] font-medium tabular-nums text-slate-400 dark:text-slate-600">
                  {notes.length}
                </span>
                {notesTableReady && (
                  <button
                    onClick={openNewNote}
                    title="Add a note"
                    className="ml-auto rounded p-1 text-slate-400 hover:bg-[var(--g-hover)] hover:text-slate-700 dark:hover:text-slate-200"
                  >
                    <Plus size={14} />
                  </button>
                )}
              </div>

              {/* No panel behind the notes: each one is its own stuck square, and the
                  dark page shows through the gaps. Overflow stays visible at the sides
                  so the tilt and the tack aren't clipped. */}
              <div className="thin-scrollbar flex flex-col gap-3 px-1.5 pb-1 pt-2 md:min-h-0 md:flex-1 md:overflow-y-auto md:overflow-x-visible">
                {!notesTableReady && (
                  <p className="rounded-lg border border-dashed border-[var(--g-line)] px-3 py-4 text-center text-[11px] leading-relaxed text-slate-400 dark:text-slate-500">
                    Notes need one more table.
                    <br />
                    Run <code className="font-mono">supabase/schema.sql</code> in the Supabase
                    SQL Editor, then reload.
                  </p>
                )}
                {notesTableReady && notes.length === 0 && (
                  <button
                    onClick={openNewNote}
                    className="rounded-lg border border-dashed border-[var(--g-line)] px-3 py-6 text-center text-xs text-slate-400 hover:border-amber-400/60 hover:text-amber-500 dark:text-slate-500"
                  >
                    Nothing noted yet.
                    <br />
                    Add what you keep forgetting.
                  </button>
                )}
                {sortedNotes.map((n) => (
                  <div
                    key={n.id}
                    style={{
                      background: stickyPaper(n.color),
                      transform: `rotate(${stickyTilt(n.id)}deg)`,
                    }}
                    className="group/note relative flex flex-col gap-1 rounded-sm px-3 py-2.5 shadow-[2px_3px_9px_-2px_rgba(0,0,0,.45)] transition-transform hover:!rotate-0"
                  >
                    {/* The tack is what reads as "pinned" — no extra badge needed. */}
                    {n.pinned && (
                      <span
                        aria-hidden
                        className="absolute -top-1.5 left-1/2 h-2.5 w-2.5 -translate-x-1/2 rounded-full bg-red-600 shadow-[0_1px_3px_rgba(0,0,0,.5)] ring-1 ring-red-800/40"
                      />
                    )}
                    <div className="flex items-start gap-1.5">
                      <button
                        onClick={() => openEditNote(n)}
                        className="min-w-0 flex-1 text-left text-[12px] font-bold leading-snug text-slate-800 hover:underline"
                      >
                        {n.title || "Untitled note"}
                      </button>
                      <div className="flex shrink-0 gap-0.5 opacity-100 transition-opacity md:opacity-0 md:group-hover/note:opacity-100">
                        <button
                          onClick={() => toggleNotePin(n)}
                          title={n.pinned ? "Unpin" : "Pin to the top"}
                          className="rounded p-0.5 text-slate-500 hover:bg-black/10 hover:text-slate-800"
                        >
                          {n.pinned ? <PinOff size={11} /> : <Pin size={11} />}
                        </button>
                        <button
                          onClick={() => setDeleteNoteTarget(n)}
                          title="Delete note"
                          className="rounded p-0.5 text-slate-500 hover:bg-red-500/15 hover:text-red-700"
                        >
                          <Trash2 size={11} />
                        </button>
                      </div>
                    </div>
                    {n.body && (
                      <p className="whitespace-pre-wrap text-[11px] leading-relaxed text-slate-600">
                        {n.body}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>

      {draggingTask && dragPos && (
        <div
          className={`pointer-events-none fixed z-50 w-64 -rotate-2 rounded-2xl border-l-[5px] bg-white p-4 opacity-95 shadow-xl ring-1 ring-slate-300 ${cardEdge(
            {
              id: draggingTask.id,
              requesterName: draggingTask.requester_name,
              dueDate: draggingTask.due_date,
              status: draggingTask.status,
            }
          )}`}
          style={{
            left: dragPos.x - dragGrabOffset.current.x,
            top: dragPos.y - dragGrabOffset.current.y,
          }}
        >
          <p className="mb-2 truncate text-sm font-medium text-slate-900">{draggingTask.title}</p>
          <span
            className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${forceLight(PRIORITY_STYLES[draggingTask.priority])}`}
          >
            {draggingTask.priority}
          </span>
        </div>
      )}

      {noteDraft && (
        <div className="animate-overlay-in fixed inset-0 z-50 flex items-center justify-center bg-black/40 px-4">
          {/* The dialog wears the note's own paper, so picking a colour previews it at
              full size instead of as a swatch you have to imagine. */}
          <div
            style={{ background: stickyPaper(noteForm.color) }}
            className="animate-modal-in w-full max-w-sm rounded-2xl p-6 shadow-xl"
          >
            <div className="mb-4 flex items-center justify-between">
              <h3 className="text-lg font-semibold text-slate-800">
                {noteDraft === "new" ? "New note" : "Edit note"}
              </h3>
              <button
                onClick={() => setNoteDraft(null)}
                className="rounded-lg p-1 text-slate-500 hover:bg-black/10 hover:text-slate-800"
              >
                <X size={18} />
              </button>
            </div>

            <div className="flex flex-col gap-3">
              <input
                autoFocus
                value={noteForm.title}
                onChange={(e) => setNoteForm({ ...noteForm, title: e.target.value })}
                placeholder="Site entry rules"
                className="w-full rounded-lg border border-black/10 bg-white/70 px-3 py-2 text-sm font-semibold text-slate-800 outline-none placeholder:font-normal placeholder:text-slate-400 focus:border-black/25"
              />
              <textarea
                value={noteForm.body}
                onChange={(e) => setNoteForm({ ...noteForm, body: e.target.value })}
                rows={5}
                placeholder="Entry at 8:00 AM sharp, gate B. Zain closes the gate at 8:30."
                className="w-full rounded-lg border border-black/10 bg-white/70 px-3 py-2 text-sm leading-relaxed text-slate-700 outline-none placeholder:text-slate-400 focus:border-black/25"
              />

              <div className="flex items-center gap-2" role="radiogroup" aria-label="Note colour">
                <span className="text-[11px] font-medium uppercase tracking-wide text-slate-500">
                  Paper
                </span>
                {STICKY_COLORS.map((c) => (
                  <button
                    key={c.key}
                    role="radio"
                    aria-checked={noteForm.color === c.key}
                    aria-label={c.label}
                    title={c.label}
                    onClick={() => setNoteForm({ ...noteForm, color: c.key })}
                    style={{ background: c.paper }}
                    className={`h-6 w-6 shrink-0 rounded-sm shadow-sm transition-transform focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-700 ${
                      noteForm.color === c.key
                        ? "scale-110 ring-2 ring-slate-800"
                        : "ring-1 ring-black/15 hover:ring-black/40"
                    }`}
                  />
                ))}
              </div>
            </div>

            <div className="mt-5 flex items-center justify-end gap-2">
              {noteDraft !== "new" && (
                <button
                  onClick={() => setDeleteNoteTarget(noteDraft)}
                  className="mr-auto rounded-lg px-3 py-2 text-sm font-medium text-red-700 hover:bg-red-500/15"
                >
                  Delete
                </button>
              )}
              <button
                onClick={() => setNoteDraft(null)}
                className="rounded-lg px-4 py-2 text-sm font-medium text-slate-600 hover:bg-black/10"
              >
                Cancel
              </button>
              <button
                onClick={saveNote}
                disabled={savingNote || (!noteForm.title.trim() && !noteForm.body.trim())}
                className="rounded-lg bg-slate-800 px-4 py-2 text-sm font-medium text-white hover:bg-slate-900 disabled:opacity-40"
              >
                {savingNote ? "Saving..." : "Save note"}
              </button>
            </div>
          </div>
        </div>
      )}

      {moveTarget && (
        <div className="animate-overlay-in fixed inset-0 z-50 flex items-center justify-center bg-black/40 px-4">
          <div className="animate-modal-in w-full max-w-sm rounded-2xl bg-[var(--g-panel)] p-6 shadow-xl">
            <div className="mb-1 flex items-center justify-between">
              <h3 className="text-lg font-semibold text-slate-900 dark:text-white">Move task</h3>
              <button
                onClick={() => setMoveTarget(null)}
                className="rounded-lg p-1 text-slate-400 hover:bg-[var(--g-hover)]"
              >
                <X size={18} />
              </button>
            </div>
            <p className="mb-4 truncate text-sm text-slate-500 dark:text-slate-400">
              {moveTarget.title}
            </p>
            <div className="flex flex-col gap-2">
              {stages.map((status) => {
                const isCurrent = status === moveTarget.status;
                return (
                  <button
                    key={status}
                    onClick={() => handleQuickMove(status)}
                    disabled={isCurrent}
                    className={`flex items-center justify-between rounded-lg border px-4 py-3 text-sm font-medium ${
                      isCurrent
                        ? "cursor-default border-blue-300 bg-blue-50 text-blue-700 dark:border-blue-500/40 dark:bg-blue-500/10 dark:text-blue-400"
                        : "border-[var(--g-line)] text-slate-700 hover:border-blue-300 hover:bg-blue-50 dark:text-slate-200 dark:hover:border-blue-500/40 dark:hover:bg-blue-500/10"
                    }`}
                  >
                    {stageLabel(status)}
                    {isCurrent && <Check size={16} />}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {viewTask && (
        <div className="animate-overlay-in fixed inset-0 z-50 flex items-center justify-center bg-black/40 px-4">
          <div
            className={`animate-modal-in relative w-full max-w-md rounded-2xl bg-[var(--g-panel)] p-6 shadow-xl ${
              stampingId === viewTask.id ? "animate-stamp-hit" : ""
            }`}
          >
            {stampingId === viewTask.id && (
              <>
                <span
                  aria-hidden
                  className="animate-stamp-in pointer-events-none absolute left-1/2 top-1/2 z-20 rounded-xl border-4 border-emerald-500 px-7 py-2 font-mono text-4xl font-bold tracking-[0.16em] text-emerald-500"
                >
                  DONE
                </span>
                {/* Thrown from the dialog's centre and allowed to fly past its edges —
                    no overflow clipping on the panel. */}
                <span aria-hidden className="pointer-events-none absolute left-1/2 top-1/2 z-20">
                  {confetti.map((p, i) => (
                    <span
                      key={i}
                      className={`animate-confetti absolute block h-3 w-2 ${
                        p.round ? "rounded-full" : "rounded-sm"
                      }`}
                      style={
                        {
                          background: p.color,
                          "--dx": p.dx,
                          "--dy": p.dy,
                          "--rot": p.rot,
                          "--dur": p.dur,
                          "--del": p.del,
                        } as React.CSSProperties
                      }
                    />
                  ))}
                </span>
              </>
            )}
            <div className="mb-4 flex items-start justify-between gap-2">
              <h3 className="text-lg font-semibold text-slate-900 dark:text-white">
                {viewTask.title}
              </h3>
              <button
                onClick={() => setViewTask(null)}
                className="shrink-0 rounded-lg p-1 text-slate-400 hover:bg-[var(--g-hover)]"
              >
                <X size={18} />
              </button>
            </div>

            <div className="flex flex-col gap-4">
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={`rounded-full border px-2 py-0.5 text-xs font-medium ${PRIORITY_STYLES[viewTask.priority]}`}
                >
                  {viewTask.priority}
                </span>
                {/* The stage chip carries the stage's own colour as a dot, so it reads as
                    "which column" rather than as a second, washed-out priority badge. */}
                <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--g-line)] px-2.5 py-0.5 text-xs font-medium text-slate-700 dark:text-slate-200">
                  <span
                    className={`h-1.5 w-1.5 shrink-0 rounded-full ${stageSwatchClass(viewTask.status)}`}
                  />
                  {stageLabel(viewTask.status)}
                </span>
                {viewTask.due_date && (
                  <span
                    className={`text-xs font-medium ${isOverdue(viewTask.due_date, viewTask.status) ? "text-red-600 dark:text-red-400" : "text-slate-500 dark:text-slate-400"}`}
                  >
                    {isOverdue(viewTask.due_date, viewTask.status) ? "Overdue · " : "Due "}
                    {formatDate(viewTask.due_date)}
                  </span>
                )}
              </div>

              {viewTask.requester_name ? (
                <div className="flex items-center gap-2">
                  <div
                    className={`flex h-7 w-7 items-center justify-center rounded-full text-xs font-semibold text-white ${avatarColor(
                      viewTask.requester_name
                    )}`}
                  >
                    {initials(viewTask.requester_name)}
                  </div>
                  <span className="text-sm text-slate-600 dark:text-slate-300">
                    {viewTask.requester_name}
                  </span>
                </div>
              ) : (
                <span className="text-sm italic text-slate-400 dark:text-slate-500">
                  No requester
                </span>
              )}

              {viewTask.notes_type === "steps" && viewTask.steps.length > 0 ? (
                <ol className="flex flex-col gap-1.5">
                  {viewTask.steps.map((s, i) => (
                    <li key={i} className="flex items-start gap-2 text-sm text-slate-700 dark:text-slate-300">
                      <span className="shrink-0 font-medium text-slate-400 dark:text-slate-500">
                        {i + 1}.
                      </span>
                      {s}
                    </li>
                  ))}
                </ol>
              ) : viewTask.description ? (
                <p className="whitespace-pre-wrap text-sm text-slate-700 dark:text-slate-300">
                  {viewTask.description}
                </p>
              ) : (
                <p className="text-sm italic text-slate-400 dark:text-slate-500">
                  No details added.
                </p>
              )}
            </div>

            {/* Finishing lives here and nowhere else, full width above the other two,
                so it takes opening the task first — no stray click can complete it. */}
            {doneStatus !== null && viewTask.status !== doneStatus && (
              <button
                onClick={() => completeTask(viewTask, doneStatus)}
                disabled={!!stampingId}
                className="mt-6 flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-500 py-3 text-sm font-bold text-emerald-950 transition-all hover:bg-emerald-400 active:scale-[.98] disabled:opacity-60"
              >
                <CheckCircle2 size={18} />
                {stampingId === viewTask.id ? "Done!" : "Mark done"}
              </button>
            )}

            <div className="mt-3 flex justify-end gap-2">
              <button
                onClick={() => setViewTask(null)}
                className="rounded-lg px-4 py-2 text-sm font-medium text-slate-600 hover:bg-[var(--g-hover)] dark:text-slate-300"
              >
                Close
              </button>
              <button
                onClick={() => {
                  const t = viewTask;
                  setViewTask(null);
                  openEdit(t);
                }}
                className="flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
              >
                <Pencil size={14} />
                Edit
              </button>
            </div>
          </div>
        </div>
      )}

      {modalTask && (
        <div className="animate-overlay-in fixed inset-0 z-50 flex items-center justify-center bg-black/40 px-4">
          <div className="animate-modal-in w-full max-w-md rounded-2xl bg-[var(--g-panel)] p-6 shadow-xl">
            <div className="mb-4 flex items-center justify-between">
              <h3 className="text-lg font-semibold text-slate-900 dark:text-white">
                {modalTask === "new" ? "Add Task" : "Edit Task"}
              </h3>
              <button
                onClick={() => setModalTask(null)}
                className="rounded-lg p-1 text-slate-400 hover:bg-[var(--g-hover)]"
              >
                <X size={18} />
              </button>
            </div>

            <div className="flex flex-col gap-3">
              <div>
                <label className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300">
                  Title
                </label>
                <input
                  autoFocus
                  value={form.title}
                  onChange={(e) => setForm({ ...form, title: e.target.value })}
                  className={INPUT_CLASS}
                  placeholder="e.g. Update quarterly report"
                />
              </div>

              <div>
                <div className="mb-1 flex items-center justify-between">
                  <label className="block text-sm font-medium text-slate-700 dark:text-slate-300">
                    Details (optional)
                  </label>
                  <div className="flex gap-0.5 rounded-lg border border-[var(--g-line)] p-0.5">
                    <button
                      type="button"
                      onClick={() => setNotesType("note")}
                      className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                        form.notesType === "note"
                          ? "bg-blue-600 text-white"
                          : "text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200"
                      }`}
                    >
                      Note
                    </button>
                    <button
                      type="button"
                      onClick={() => setNotesType("steps")}
                      className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                        form.notesType === "steps"
                          ? "bg-blue-600 text-white"
                          : "text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200"
                      }`}
                    >
                      Steps
                    </button>
                  </div>
                </div>

                {form.notesType === "note" ? (
                  <textarea
                    value={form.description}
                    onChange={(e) => setForm({ ...form, description: e.target.value })}
                    rows={2}
                    className={INPUT_CLASS}
                    placeholder="Add any extra context..."
                  />
                ) : (
                  <div className="flex flex-col gap-2">
                    {form.steps.map((step, i) => (
                      <div key={i} className="flex items-center gap-2">
                        <span className="w-4 shrink-0 text-right text-xs font-medium text-slate-400 dark:text-slate-500">
                          {i + 1}.
                        </span>
                        <input
                          autoFocus={i === form.steps.length - 1 && form.steps.length > 1}
                          value={step}
                          onChange={(e) => updateStep(i, e.target.value)}
                          className={INPUT_CLASS}
                          placeholder={`Step ${i + 1}`}
                        />
                        <button
                          type="button"
                          onClick={() => removeStep(i)}
                          className="shrink-0 rounded p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-500/10 dark:hover:text-red-400"
                        >
                          <X size={14} />
                        </button>
                      </div>
                    ))}
                    <button
                      type="button"
                      onClick={addStep}
                      className="flex items-center gap-1.5 self-start rounded-lg px-2 py-1 text-xs font-medium text-blue-600 hover:bg-blue-50 dark:text-blue-400 dark:hover:bg-blue-500/10"
                    >
                      <Plus size={14} />
                      Add step
                    </button>
                  </div>
                )}
              </div>

              <div>
                <label className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300">
                  Requester (optional)
                </label>
                <input
                  value={form.requesterName}
                  onChange={(e) => setForm({ ...form, requesterName: e.target.value })}
                  className={INPUT_CLASS}
                  placeholder="e.g. Sara"
                  list="requester-suggestions"
                />
                <datalist id="requester-suggestions">
                  {requesterOptions.map((name) => (
                    <option key={name} value={name} />
                  ))}
                </datalist>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300">
                    Priority
                  </label>
                  <select
                    value={form.priority}
                    onChange={(e) =>
                      setForm({ ...form, priority: e.target.value as PriorityValue })
                    }
                    className={INPUT_CLASS}
                  >
                    {PRIORITIES.map((p) => (
                      <option key={p} value={p}>
                        {p}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300">Status</label>
                  <select
                    value={form.status}
                    onChange={(e) => setForm({ ...form, status: e.target.value as StatusValue })}
                    className={INPUT_CLASS}
                  >
                    {stages.map((s) => (
                      <option key={s} value={s}>
                        {stageLabel(s)}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300">Due date</label>
                <input
                  type="date"
                  value={form.dueDate}
                  onChange={(e) => setForm({ ...form, dueDate: e.target.value })}
                  className={INPUT_CLASS}
                />
              </div>
            </div>

            <div className="mt-6 flex justify-end gap-2">
              <button
                onClick={() => setModalTask(null)}
                className="rounded-lg px-4 py-2 text-sm font-medium text-slate-600 hover:bg-[var(--g-hover)] dark:text-slate-300"
              >
                Cancel
              </button>
              <button
                onClick={handleSave}
                disabled={saving || !form.title.trim()}
                className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-60"
              >
                {saving ? "Saving..." : "Save"}
              </button>
            </div>
          </div>
        </div>
      )}

      {deleteBoardConfirm && board && (
        <div className="animate-overlay-in fixed inset-0 z-50 flex items-center justify-center bg-black/40 px-4">
          <div className="animate-modal-in w-full max-w-sm rounded-2xl bg-[var(--g-panel)] p-6 shadow-xl">
            <h3 className="text-lg font-semibold text-slate-900 dark:text-white">Delete board?</h3>
            <p className="mt-2 text-sm text-slate-500 dark:text-slate-400">
              Are you sure you want to delete{" "}
              <span className="font-medium text-slate-700 dark:text-slate-300">
                "{board.name}"
              </span>
              ? All {tasks.length} task{tasks.length === 1 ? "" : "s"} on it will be deleted too.
              This can't be undone.
            </p>
            <div className="mt-6 flex justify-end gap-2">
              <button
                onClick={() => setDeleteBoardConfirm(false)}
                className="rounded-lg px-4 py-2 text-sm font-medium text-slate-600 hover:bg-[var(--g-hover)] dark:text-slate-300"
              >
                Cancel
              </button>
              <button
                onClick={confirmDeleteBoard}
                className="rounded-lg bg-red-600 px-4 py-2 text-sm font-medium text-white hover:bg-red-700"
              >
                Delete
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Sits above the edit dialog (z-60) because one of the two ways to reach it is
          the Delete button inside that dialog. */}
      {deleteNoteTarget && (
        <div className="animate-overlay-in fixed inset-0 z-[60] flex items-center justify-center bg-black/50 px-4">
          <div className="animate-modal-in w-full max-w-sm rounded-2xl bg-[var(--g-panel)] p-6 shadow-xl">
            <h3 className="text-lg font-semibold text-slate-900 dark:text-white">Delete note?</h3>
            <p className="mt-2 text-sm text-slate-500 dark:text-slate-400">
              Are you sure you want to delete{" "}
              <span className="font-medium text-slate-700 dark:text-slate-300">
                "{deleteNoteTarget.title || "Untitled note"}"
              </span>
              ? This can&apos;t be undone.
            </p>
            <div className="mt-6 flex justify-end gap-2">
              <button
                onClick={() => setDeleteNoteTarget(null)}
                className="rounded-lg px-4 py-2 text-sm font-medium text-slate-600 hover:bg-[var(--g-hover)] dark:text-slate-300"
              >
                Cancel
              </button>
              <button
                onClick={confirmDeleteNote}
                className="rounded-lg bg-red-600 px-4 py-2 text-sm font-medium text-white hover:bg-red-700"
              >
                Delete
              </button>
            </div>
          </div>
        </div>
      )}

      {deleteTarget && (
        <div className="animate-overlay-in fixed inset-0 z-50 flex items-center justify-center bg-black/40 px-4">
          <div className="animate-modal-in w-full max-w-sm rounded-2xl bg-[var(--g-panel)] p-6 shadow-xl">
            <h3 className="text-lg font-semibold text-slate-900 dark:text-white">Delete task?</h3>
            <p className="mt-2 text-sm text-slate-500 dark:text-slate-400">
              Are you sure you want to delete{" "}
              <span className="font-medium text-slate-700 dark:text-slate-300">
                "{deleteTarget.title}"
              </span>
              ? This can't be undone.
            </p>
            <div className="mt-6 flex justify-end gap-2">
              <button
                onClick={() => setDeleteTarget(null)}
                disabled={deleting}
                className="rounded-lg px-4 py-2 text-sm font-medium text-slate-600 hover:bg-[var(--g-hover)] disabled:opacity-60 dark:text-slate-300"
              >
                Cancel
              </button>
              <button
                onClick={confirmDelete}
                disabled={deleting}
                className="rounded-lg bg-red-600 px-4 py-2 text-sm font-medium text-white hover:bg-red-700 disabled:opacity-60"
              >
                {deleting ? "Deleting..." : "Delete"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
