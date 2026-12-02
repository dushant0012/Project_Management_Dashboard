import { upload } from "@canva/asset";
import { addElementAtPoint, openDesign } from "@canva/design";

export type BridgeImage = {
  url: string;
  thumbnailUrl: string;
  mimeType: "image/jpeg" | "image/png" | "image/webp";
  altText: string;
  aiDisclosure: "none" | "app_generated";
};

export type ImagePlacement = {
  top: number;
  left: number;
  width: number;
  height: number;
};

export type ImageDimensions = Pick<ImagePlacement, "width" | "height">;

type Rectangle = {
  top: number;
  left: number;
  right: number;
  bottom: number;
};

const MAX_WIDTH = 240;
const MAX_HEIGHT = 360;

const GAP = 20;
const START_TOP = 60;
const START_LEFT = 60;
const COLUMNS = 3;
const MIN_CANVA_COORDINATE = -32768;
const MAX_CANVA_COORDINATE = 32767;
const MAX_SEARCH_STEPS = 128;

function requireHttps(value: string) {
  const url = new URL(value);

  if (url.protocol !== "https:" || url.username || url.password) {
    throw new Error(
      "An HTTPS URL without embedded credentials is required",
    );
  }
}

function rectanglesOverlap(a: Rectangle, b: Rectangle) {
  return (
    a.left < b.right &&
    a.right > b.left &&
    a.top < b.bottom &&
    a.bottom > b.top
  );
}

function toRectangle(placement: ImagePlacement): Rectangle {
  return {
    top: placement.top,
    left: placement.left,
    right: placement.left + placement.width,
    bottom: placement.top + placement.height,
  };
}

function expandRectangle(rectangle: Rectangle): Rectangle {
  return {
    top: rectangle.top - GAP,
    left: rectangle.left - GAP,
    right: rectangle.right + GAP,
    bottom: rectangle.bottom + GAP,
  };
}

async function getOccupiedRectangles(): Promise<Rectangle[]> {
  const rectangles: Rectangle[] = [];

  await openDesign({ type: "current_page" }, async (session) => {
    if (session.page.type !== "absolute") {
      throw new Error(
        "The current Canva page does not support image placement",
      );
    }

    session.page.elements.forEach((element) => {
      rectangles.push({
        top: element.top,
        left: element.left,
        right: element.left + element.width,
        bottom: element.top + element.height,
      });
    });

    await session.sync();
  });

  return rectangles;
}

export async function getImageDimensions(
  image: BridgeImage,
): Promise<ImageDimensions> {
  requireHttps(image.url);

  const preview = new Image();
  preview.src = image.url;

  await preview.decode();

  if (!preview.naturalWidth || !preview.naturalHeight) {
    throw new Error(`Unable to read dimensions for ${image.altText}`);
  }

  const scale = Math.min(
    MAX_WIDTH / preview.naturalWidth,
    MAX_HEIGHT / preview.naturalHeight,
    1,
  );

  return {
    width: preview.naturalWidth * scale,
    height: preview.naturalHeight * scale,
  };
}

function createBatchLayout(
  dimensions: readonly ImageDimensions[],
  origin: { top: number; left: number },
): ImagePlacement[] {
  const rowHeights: number[] = [];

  for (let index = 0; index < dimensions.length; index += COLUMNS) {
    const rowDimensions = dimensions.slice(index, index + COLUMNS);
    rowHeights.push(
      Math.max(...rowDimensions.map((dimension) => dimension.height)),
    );
  }

  const rowTops: number[] = [];
  let currentTop = origin.top;

  for (const rowHeight of rowHeights) {
    rowTops.push(currentTop);
    currentTop += rowHeight + GAP;
  }

  return dimensions.map((dimension, index) => {
    const row = Math.floor(index / COLUMNS);
    const rowTop = rowTops[row];

    if (rowTop === undefined) {
      throw new Error("Unable to calculate Canva image placement");
    }

    return {
      top: rowTop,
      left: origin.left + (index % COLUMNS) * (MAX_WIDTH + GAP),
      width: dimension.width,
      height: dimension.height,
    };
  });
}

function isCollisionFree(
  placements: readonly ImagePlacement[],
  occupiedRectangles: readonly Rectangle[],
) {
  const newRectangles = placements.map(toRectangle);
  const expandedOccupied = occupiedRectangles.map(expandRectangle);

  for (const rectangle of newRectangles) {
    if (
      expandedOccupied.some((occupied) =>
        rectanglesOverlap(rectangle, occupied),
      )
    ) {
      return false;
    }
  }

  for (let index = 0; index < newRectangles.length; index += 1) {
    const rectangle = newRectangles[index];

    if (!rectangle) {
      return false;
    }

    for (
      let comparisonIndex = index + 1;
      comparisonIndex < newRectangles.length;
      comparisonIndex += 1
    ) {
      const comparison = newRectangles[comparisonIndex];

      if (
        !comparison ||
        rectanglesOverlap(expandRectangle(rectangle), comparison)
      ) {
        return false;
      }
    }
  }

  return true;
}

function isWithinCanvaPlacementBounds(
  placements: readonly ImagePlacement[],
) {
  return placements.every((placement) => {
    const rectangle = toRectangle(placement);

    return (
      Number.isFinite(placement.top) &&
      Number.isFinite(placement.left) &&
      Number.isFinite(placement.width) &&
      Number.isFinite(placement.height) &&
      placement.top >= MIN_CANVA_COORDINATE &&
      placement.left >= MIN_CANVA_COORDINATE &&
      placement.width > 0 &&
      placement.width <= MAX_CANVA_COORDINATE &&
      placement.height > 0 &&
      placement.height <= MAX_CANVA_COORDINATE &&
      rectangle.right <= MAX_CANVA_COORDINATE &&
      rectangle.bottom <= MAX_CANVA_COORDINATE
    );
  });
}

function candidateOrigins(
  occupiedRectangles: readonly Rectangle[],
): Array<{ top: number; left: number }> {
  if (occupiedRectangles.length === 0) {
    return [{ top: START_TOP, left: START_LEFT }];
  }

  const byDistance = (a: Rectangle, b: Rectangle) =>
    Math.abs(a.left - START_LEFT) + Math.abs(a.top - START_TOP) -
    (Math.abs(b.left - START_LEFT) + Math.abs(b.top - START_TOP));
  const nearby = [...occupiedRectangles].sort(byDistance);
  const maxRight = Math.max(
    ...occupiedRectangles.map((rectangle) => rectangle.right),
  );
  const maxBottom = Math.max(
    ...occupiedRectangles.map((rectangle) => rectangle.bottom),
  );
  const candidates: Array<{ top: number; left: number }> = [
    { top: START_TOP, left: START_LEFT },
  ];

  for (const rectangle of nearby) {
    candidates.push(
      {
        top: Math.max(START_TOP, rectangle.top),
        left: rectangle.right + GAP,
      },
      {
        top: rectangle.bottom + GAP,
        left: Math.max(START_LEFT, rectangle.left),
      },
    );
  }

  candidates.push(
    { top: START_TOP, left: maxRight + GAP },
    { top: maxBottom + GAP, left: START_LEFT },
  );

  for (let step = 1; step <= MAX_SEARCH_STEPS; step += 1) {
    candidates.push(
      {
        top: START_TOP,
        left: START_LEFT + step * (MAX_WIDTH + GAP),
      },
      {
        top: START_TOP + step * (MAX_HEIGHT + GAP),
        left: START_LEFT,
      },
    );
  }

  return candidates;
}

export async function calculateBatchPlacements(
  dimensions: readonly ImageDimensions[],
): Promise<ImagePlacement[]> {
  if (dimensions.length === 0) {
    return [];
  }

  const occupiedRectangles = await getOccupiedRectangles();

  for (const origin of candidateOrigins(occupiedRectangles)) {
    const placements = createBatchLayout(dimensions, origin);
    const debugPlacements = placements.map((placement, index) => ({
      index,
      top: placement.top,
      left: placement.left,
      width: placement.width,
      height: placement.height,
    }));

    console.log("[STYLEHUB DEBUG] CANDIDATE", {
      origin,
      placements: debugPlacements,
    });

    const isWithinBounds = isWithinCanvaPlacementBounds(placements);

    if (!isWithinBounds) {
      console.log("[STYLEHUB DEBUG] REJECTED", { reason: "bounds" });
      continue;
    }

    const hasNoCollisions = isCollisionFree(
      placements,
      occupiedRectangles,
    );

    if (!hasNoCollisions) {
      console.log("[STYLEHUB DEBUG] REJECTED", {
        reason: "collision",
      });
      continue;
    }

    console.log("[STYLEHUB DEBUG] ACCEPTED", {
      placements: debugPlacements,
    });
    return placements;
  }

  throw new Error("Unable to find a collision-free area for this image batch");
}

export async function insertImage(
  image: BridgeImage,
  placement: ImagePlacement,
) {
  requireHttps(image.url);
  requireHttps(image.thumbnailUrl);

  const asset = await upload({
    type: "image",

    // IMPORTANT:
    // Upload the original image, not the Canva thumbnail.
    url: image.url,

    // Thumbnail is only used as the preview.
    thumbnailUrl: image.thumbnailUrl,

    mimeType: image.mimeType,
    aiDisclosure: image.aiDisclosure,
  });

  await asset.whenUploaded();

  console.log("[STYLEHUB DEBUG] INSERT", {
    altText: image.altText,
    top: placement.top,
    left: placement.left,
    width: placement.width,
    height: placement.height,
  });

  await addElementAtPoint({
    type: "image",
    ref: asset.ref,
    altText: {
      text: image.altText,
      decorative: false,
    },
    top: placement.top,
    left: placement.left,
    width: placement.width,
    height: placement.height,
  });
}
