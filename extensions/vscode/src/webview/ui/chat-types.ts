import type { Strings } from "../../localization";
import type { ConversationMode, PermissionLevel } from "../../types";
import type { State } from "../host";

export interface Actions {
  send: (text: string, mode: ConversationMode) => void;
  setMode: (mode: ConversationMode) => void;
  setPermission: (level: PermissionLevel) => void;
  selectProfile: (id: string) => void;
  newSession: () => void;
  selectSession: (id: string) => void;
  openConfig: () => void;
  openSettings: () => void;
}

export interface ChatProps {
  state: State;
  labels: Strings;
  actions: Actions;
}

export interface Attachment {
  key: string;
  label: string;
  text: string;
}
