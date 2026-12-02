export interface SnapResult {
  x: number;
  y: number;
  snappedX: boolean;
  snappedY: boolean;
}

export class SnapEngine {
  snapToGrid = false;
  gridSize = 10;

  // Snaps coordinates to active grid layout constraints
  snap(x: number, y: number): SnapResult {
    if (!this.snapToGrid) {
      return { x, y, snappedX: false, snappedY: false };
    }
    const sx = Math.round(x / this.gridSize) * this.gridSize;
    const sy = Math.round(y / this.gridSize) * this.gridSize;
    return {
      x: sx,
      y: sy,
      snappedX: sx !== x,
      snappedY: sy !== y,
    };
  }
}
