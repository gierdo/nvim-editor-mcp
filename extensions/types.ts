export interface NvimInstanceInfo {
  socket: string;
  cwd: string;
  buffers: string[];
  herdr_pane_id?: string;
  herdr_tab_id?: string;
  herdr_workspace_id?: string;
  herdr_tab_label?: string;
  herdr_workspace_label?: string;
  attached?: boolean;
  recommended?: boolean;
}

export interface EditorContext {
  active_file: string;
  cursor: [number, number];
  total_lines: number;
  modified: boolean;
  filetype: string;
  open_buffers: string[];
  cwd: string;
}

export interface DiagnosticItem {
  path: string;
  line: number;
  col: number;
  severity: 1 | 2 | 3 | 4;
  message: string;
  source?: string;
}

export interface QuickfixItem {
  path: string;
  line: number;
  col?: number;
  text: string;
}

export interface EditLocation {
  path: string;
  line: number;
  toolName: string;
  timestamp: number;
}

export interface NvimExtensionConfig {
  autoFollowEdits: boolean;
  autoQuickfixOnFailure: boolean;
  notifyOnTurnEnd: boolean;
  saveDirtyBuffersBeforeEdit: boolean;
  injectEditorContext: boolean;
  socket?: string;
}

export interface NvimState {
  currentSocket: string | null;
  recentEdits: EditLocation[];
  recentFindings: QuickfixItem[];
  config: NvimExtensionConfig;
}
