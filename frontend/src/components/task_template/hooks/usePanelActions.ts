import {
  useCreateFolderMutation, useCreateSpaceMutation, useDeleteFolderMutation, useDeleteSpaceMutation, useMoveListToSpaceMutation, useRenameFolderMutation,
  useSaveListsMutation, useSetListLookMutation, useUpdateSpaceMutation,
} from "../../../store/taskManagementApi";
import type { PanelPlace } from "../../task_management/SidePanel";
import { GROUP_COLORS, listKey, listName, newClientId, sameNameInSpace, type BoardFolder, type BoardList, type BoardResponse, type BoardSpace, type Me } from "../../task_management/model";

type Confirm = { title: string; detail: string; label: string; run: () => void };

/** Everything the left panel needs: where you are, the counts, and what its space / folder / board menus do. */
export function usePanelActions({ me, board, lists, connectionKey, pageUrl, counts, total, myOpen, myToday, place, onPlace, show, run, notifyError, copy, confirm, openList, renameListTo, askDeleteList }: {
  me: Me | undefined; board: BoardResponse | undefined; lists: BoardList[]; connectionKey: string; pageUrl: string;
  counts: Record<string, number>; total: number; myOpen: number; myToday: number; place: PanelPlace; onPlace: (place: PanelPlace) => void;
  show: (text: string, tone?: "ok" | "error") => void; run: (promise: Promise<unknown>, done?: string) => void; notifyError: (error: unknown) => void;
  copy: (text: string, label: string) => void; confirm: (dialog: Confirm) => void;
  /** Opens a board in the Tasks section. */
  openList: (title: string) => void;
  renameListTo: (list: BoardList, title: string) => void; askDeleteList: (list: BoardList) => void;
}) {
  const [createSpace] = useCreateSpaceMutation();
  const [updateSpace] = useUpdateSpaceMutation();
  const [deleteSpace] = useDeleteSpaceMutation();
  const [moveListToSpace] = useMoveListToSpaceMutation();
  const [saveLists] = useSaveListsMutation();
  const [setListLook] = useSetListLookMutation();
  const [createFolder] = useCreateFolderMutation();
  const [renameFolder] = useRenameFolderMutation();
  const [deleteFolder] = useDeleteFolderMutation();
  const spaces = board?.spaces ?? [];
  if (!me) return null;
  return {
    spaces, folders: board?.folders ?? [], lists, counts, total, myOpen, myToday, place, canEdit: me.can_edit, onPlace,
    onNewSpace: (title: string) => {
      if (spaces.some((s) => s.title.toLowerCase() === title.toLowerCase())) { show("A space with that name already exists", "error"); return; }
      run(createSpace({ connectionKey, title }).unwrap(), `Space “${title}” added`);
    },
    onRenameSpace: (space: BoardSpace, title: string) => run(updateSpace({ connectionKey, id: space.id, title }).unwrap(), "Space renamed"),
    onDeleteSpace: (space: BoardSpace) => confirm({
      title: `Delete the “${space.title}” space?`, detail: "Only the space goes. Its lists and every task in them stay, under All tasks.", label: "Delete space",
      run: () => run(deleteSpace({ connectionKey, id: space.id }).unwrap(), `Space “${space.title}” deleted`),
    }),
    onNewList: (space: BoardSpace, title: string, folder?: BoardFolder) => {
      if (sameNameInSpace(title, space.id, lists)) { show(`${space.title} already has a list called “${title}”`, "error"); return; }
      const same = lists.find((l) => l.title.toLowerCase() === title.toLowerCase());
      // A board of that name with no space (e.g. its space was deleted) comes into this space with all its tasks.
      if (same && !spaces.some((s) => s.id === same.space_id)) {
        run(moveListToSpace({ connectionKey, listId: same.id, spaceId: space.id, folderId: folder?.id ?? null }).unwrap().then(() => { openList(same.title); }), `“${same.title}” and its tasks moved into ${space.title}`);
        return;
      }
      const id = newClientId("list-");
      const key = listKey(title, id, lists);
      // Open it, so its own columns show and not those of the board you were on.
      run(saveLists({ connectionKey, lists: [...lists, { id, title: key, position: lists.length, color: GROUP_COLORS[lists.length % GROUP_COLORS.length], space_id: space.id, folder_id: folder?.id ?? null }] }).unwrap().then(() => { openList(key); }), `List “${title}” added`);
    },
    onNewFolder: (space: BoardSpace, title: string) => run(createFolder({ connectionKey, spaceId: space.id, title }).unwrap(), `Folder “${title}” added`),
    onColorSpace: (space: BoardSpace, color: string) => run(updateSpace({ connectionKey, id: space.id, color }).unwrap(), "Colour changed"),
    onCopyLink: (space: BoardSpace) => copy(`${pageUrl}?space=${encodeURIComponent(space.id)}`, "Space link"),
    onRenameFolder: (folder: BoardFolder, title: string) => run(renameFolder({ connectionKey, id: folder.id, title }).unwrap(), "Folder renamed"),
    onDeleteFolder: (folder: BoardFolder) => confirm({
      title: `Delete the “${folder.title}” folder?`, detail: "Only the folder goes. Its lists and every task in them stay in the space.", label: "Delete folder",
      run: () => run(deleteFolder({ connectionKey, id: folder.id }).unwrap(), `Folder “${folder.title}” deleted`),
    }),
    onRenameList: renameListTo,
    onDeleteList: askDeleteList,
    onLookList: (list: BoardList, icon: string | null, color: string | null) => { void setListLook({ connectionKey, id: list.id, icon, color }).unwrap().catch(notifyError); },
    // Dropped on another board: it takes that board's place, and its space and folder.
    onDropList: (list: BoardList, to: BoardList, after: boolean) => {
      const next = lists.filter((l) => l.id !== list.id);
      next.splice(next.findIndex((l) => l.id === to.id) + (after ? 1 : 0), 0, { ...list, space_id: to.space_id, folder_id: to.folder_id ?? null });
      void saveLists({ connectionKey, lists: next }).unwrap().catch(notifyError);
    },
    onMoveList: (list: BoardList, space: BoardSpace | null, folder?: BoardFolder | null) => run(moveListToSpace({ connectionKey, listId: list.id, spaceId: space?.id ?? null, folderId: folder?.id ?? null }).unwrap(),
      space ? `Moved “${listName(list.title)}” to ${space.title}${folder ? ` › ${folder.title}` : ""}` : `“${listName(list.title)}” taken out of its space`),
  };
}
