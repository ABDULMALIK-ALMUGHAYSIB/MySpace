import type { PriorityValue, StatusValue } from "./task-meta";

export type NotesType = "note" | "steps";

export type Board = {
  id: string;
  name: string;
  stage_labels: Partial<Record<StatusValue, string>>;
  stage_order: StatusValue[];
  stage_colors: Partial<Record<StatusValue, string>>;
  user_id: string;
  created_at: string;
};

// A short reminder pinned to one board's Notes column. Separate from Note, which is a
// full BlockNote document on the Notes page.
export type BoardNote = {
  id: string;
  title: string;
  body: string;
  pinned: boolean;
  color: string;
  position: number;
  board_id: string;
  user_id: string;
  created_at: string;
  updated_at: string;
};

export type Note = {
  id: string;
  title: string;
  content: string;
  user_id: string;
  created_at: string;
  updated_at: string;
};

export type Email = {
  id: string;
  title: string;
  content: string;
  user_id: string;
  created_at: string;
  updated_at: string;
};

export type Task = {
  id: string;
  title: string;
  description: string | null;
  notes_type: NotesType;
  steps: string[];
  priority: PriorityValue;
  status: StatusValue;
  due_date: string | null;
  requester_name: string | null;
  board_id: string;
  position: number;
  user_id: string;
  created_at: string;
  updated_at: string;
};
