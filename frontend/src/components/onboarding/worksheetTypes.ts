export interface WorksheetData {
  headers: string[];
  rows: string[][];
  source_url: string;
  can_edit?: boolean;
  access_rows?: WorksheetRowVersion[];
  history_rows?: WorksheetRowVersion[];
  row_versions?: WorksheetRowVersion[];
  record_keys?: (string | null)[];
  setting_ids?: string[];
}

export interface WorksheetRowVersion {
  row_index: number;
  revision: string;
}
