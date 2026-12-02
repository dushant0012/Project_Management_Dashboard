export type IncomingBatchPriority = "Low" | "Medium" | "High" | "Urgent";
export type IncomingBatchStatus = "Active" | "Stuck" | "Exception" | "Completed";
export type IncomingStageStatus = "pending" | "active" | "completed" | "stuck";

export type IncomingEmployee = {
  id: string;
  name: string;
  role: "Operator" | "Manager" | "Lead";
  color: string;
};

export type IncomingBatchStage = {
  id: string;
  label: string;
  description: string;
  owner: string;
  status: IncomingStageStatus;
  completedBy?: string;
  completedAt?: string;
};

export type IncomingBatchActivity = {
  id: string;
  person: string;
  action: string;
  detail: string;
  time: string;
};

export type IncomingBatchException = {
  id: string;
  stageId: string;
  title: string;
  owner: string;
  createdAt: string;
  status: "Open" | "Resolved";
};

export type IncomingBatch = {
  id: string;
  name: string;
  vendor: string;
  destination: string;
  owner: string;
  totalItems: number;
  priority: IncomingBatchPriority;
  status: IncomingBatchStatus;
  eta: string;
  createdAt: string;
  updatedAt: string;
  notes: string;
  stages: IncomingBatchStage[];
  activity: IncomingBatchActivity[];
  exceptions: IncomingBatchException[];
};

export const incomingEmployees: IncomingEmployee[] = [
  { id: "adelina", name: "Adelina", role: "Operator", color: "#4cf0d0" },
  { id: "carol", name: "Carol", role: "Manager", color: "#a56dff" },
  { id: "prerena", name: "Prerena", role: "Operator", color: "#6ec6ff" },
  { id: "shy", name: "Shy", role: "Operator", color: "#ff4fa3" },
  { id: "edmund", name: "Edmund", role: "Lead", color: "#ffb84f" },
  { id: "aiza", name: "Aiza", role: "Operator", color: "#7ce38b" },
];

export const incomingVendors = [
  "MNM Couture",
  "Liv Couture",
  "Mac Duggal",
  "LaDivine",
  "Cinderella Divine",
];

export const incomingDestinations = [
  "KOS Couture",
  "TDO",
  "WDO",
  "New York",
  "Faire",
];

export const defaultIncomingStages = [
  {
    id: "pictures",
    label: "Pictures received",
    description: "Confirm vendor images are received and usable.",
    owner: "Adelina",
  },
  {
    id: "tdo-master",
    label: "TDO master complete",
    description: "Create or update the master product record.",
    owner: "Prerena",
  },
  {
    id: "destination",
    label: "Sent to destination store",
    description: "Move the batch to the requested destination store.",
    owner: "Adelina",
  },
  {
    id: "channel",
    label: "Channel assignment verified",
    description: "Verify listing channel and store assignment.",
    owner: "Carol",
  },
  {
    id: "sync",
    label: "Sync verified",
    description: "Confirm products are synced and ready to list.",
    owner: "Shy",
  },
];

export function buildIncomingStages(activeIndex = 0, completedThrough = -1): IncomingBatchStage[] {
  return defaultIncomingStages.map((stage, index) => ({
    ...stage,
    status: index <= completedThrough ? "completed" : index === activeIndex ? "active" : "pending",
    completedBy: index <= completedThrough ? incomingEmployees[index % incomingEmployees.length].name : undefined,
    completedAt: index <= completedThrough ? "2026-08-20T10:30:00.000Z" : undefined,
  }));
}

export const dummyIncomingBatches: IncomingBatch[] = [
  {
    id: "NEW-1000",
    name: "Liv Couture - PO-2233",
    vendor: "Liv Couture",
    destination: "KOS Couture",
    owner: "Adelina",
    totalItems: 20,
    priority: "High",
    status: "Active",
    eta: "2026-08-22",
    createdAt: "2026-08-20T08:15:00.000Z",
    updatedAt: "2026-08-20T11:05:00.000Z",
    notes: "Images and master are done. Destination store handoff is in progress.",
    stages: buildIncomingStages(2, 1),
    exceptions: [],
    activity: [
      { id: "act-1000-1", person: "Adelina", action: "Completed", detail: "Pictures received", time: "2026-08-20T09:10:00.000Z" },
      { id: "act-1000-2", person: "Prerena", action: "Completed", detail: "TDO master complete", time: "2026-08-20T10:30:00.000Z" },
    ],
  },
  {
    id: "NEW-1001",
    name: "New York - May Queen new styles",
    vendor: "MNM Couture",
    destination: "New York",
    owner: "Carol",
    totalItems: 38,
    priority: "Urgent",
    status: "Exception",
    eta: "2026-08-21",
    createdAt: "2026-08-19T07:45:00.000Z",
    updatedAt: "2026-08-20T10:10:00.000Z",
    notes: "Vendor sent partial media. Needs manager decision before channel verification.",
    stages: buildIncomingStages(3, 2).map(stage => stage.id === "channel" ? { ...stage, status: "stuck" } : stage),
    exceptions: [
      {
        id: "exc-1001-1",
        stageId: "channel",
        title: "Missing store listing channel",
        owner: "Carol",
        createdAt: "2026-08-20T10:10:00.000Z",
        status: "Open",
      },
    ],
    activity: [
      { id: "act-1001-1", person: "Adelina", action: "Completed", detail: "Pictures received", time: "2026-08-19T09:00:00.000Z" },
      { id: "act-1001-2", person: "Prerena", action: "Completed", detail: "TDO master complete", time: "2026-08-19T12:30:00.000Z" },
      { id: "act-1001-3", person: "Carol", action: "Flagged", detail: "Missing store listing channel", time: "2026-08-20T10:10:00.000Z" },
    ],
  },
  {
    id: "NEW-1002",
    name: "KOS - Mac Duggal restock",
    vendor: "Mac Duggal",
    destination: "KOS Couture",
    owner: "Shy",
    totalItems: 23,
    priority: "Medium",
    status: "Active",
    eta: "2026-08-24",
    createdAt: "2026-08-20T06:25:00.000Z",
    updatedAt: "2026-08-20T08:50:00.000Z",
    notes: "Restock batch. No blocker yet.",
    stages: buildIncomingStages(1, 0),
    exceptions: [],
    activity: [
      { id: "act-1002-1", person: "Aiza", action: "Completed", detail: "Pictures received", time: "2026-08-20T08:50:00.000Z" },
    ],
  },
];
