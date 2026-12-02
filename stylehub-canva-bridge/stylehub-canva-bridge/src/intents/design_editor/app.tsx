import { useEffect, useRef, useState } from "react";
import { useFeatureSupport } from "@canva/app-hooks";
import { Button, Rows, Text } from "@canva/app-ui-kit";
import { addElementAtPoint } from "@canva/design";
import { FormattedMessage, useIntl } from "react-intl";
import * as styles from "styles/components.css";
import {
  calculateBatchPlacements,
  getImageDimensions,
  insertImage,
} from "./bridge";

import {
  claimPlacement,
  discoverPendingPlacement,
  finishPlacement,
  reportPlacementItem,
  sanitizeError,
  startPlacementItem,
} from "./placement_api";

import type { PendingPlacement, PlacementSummary } from "./placement_types";

export const App = () => {
  const intl = useIntl();
  const supported = useFeatureSupport();

  const lock = useRef(false);
  const autoAttemptedRequestId = useRef<string | null>(null);

  const [pending, setPending] = useState<PendingPlacement | null>(null);

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState("");
  const [error, setError] = useState("");
  const [summary, setSummary] = useState<PlacementSummary | null>(null);

  async function loadPending() {
    setLoading(true);
    setError("");

    try {
      setPending(await discoverPendingPlacement());
    } catch (cause) {
      setError(
        sanitizeError(
          cause instanceof Error
            ? cause.message
            : "Unable to check pending placements",
        ),
      );
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadPending();
  }, []);

  async function placeAssets() {
    if (lock.current || !pending || !supported(addElementAtPoint)) {
      return;
    }

    lock.current = true;
    setBusy(true);
    setError("");
    setSummary(null);

    try {
      const claim = await claimPlacement(pending);

      /*
       * First calculate the dimensions of every image.
       *
       * This is important because row height must be based
       * on the tallest image in that row.
       */
      const dimensions = await Promise.all(
        claim.assets.map((asset) => getImageDimensions(asset)),
      );
      const placements = await calculateBatchPlacements(dimensions);

      let completed = 0;

      for (const [index, asset] of claim.assets.entries()) {
        const attemptId = crypto.randomUUID();

        setProgress(
          `Placing ${index + 1} of ${claim.assets.length}: ${asset.filename}`,
        );

        await startPlacementItem(claim, asset.itemId, attemptId);

        try {
          const placement = placements[index];

          if (!placement) {
            throw new Error("Unable to calculate Canva image placement");
          }

          await insertImage(asset, placement);
        } catch (cause) {
          const insertionError =
            cause instanceof Error
              ? cause
              : new Error("Canva image insertion failed");

          await reportPlacementItem(
            claim,
            asset.itemId,
            attemptId,
            "failed",
            insertionError,
          );

          continue;
        }

        await reportPlacementItem(
          claim,
          asset.itemId,
          attemptId,
          "placed",
        );

        completed += 1;

        setProgress(
          `Placed ${completed} of ${claim.assets.length}`,
        );
      }

      const result = await finishPlacement(claim);

      setSummary(result);
      setPending(null);
      setProgress("Placement finished");
    } catch (cause) {
      setError(
        sanitizeError(
          cause instanceof Error
            ? cause.message
            : "Placement failed",
        ),
      );
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  useEffect(() => {
    if (
      loading ||
      !pending ||
      !supported(addElementAtPoint) ||
      pending.requestId === autoAttemptedRequestId.current
    ) {
      return;
    }

    autoAttemptedRequestId.current = pending.requestId;
    void placeAssets();
  }, [loading, pending, supported]);

  return (
    <div className={styles.scrollContainer}>
      <Rows spacing="2u">
        <Text>
          <FormattedMessage
            defaultMessage="StyleHub placement"
            description="Placement title"
          />
        </Text>

        {loading ? (
          <Text>
            <FormattedMessage
              defaultMessage="Checking this Whiteboard for StyleHub assets…"
              description="Pending placement loading text"
            />
          </Text>
        ) : pending ? (
          <Text>
            <FormattedMessage
              defaultMessage="{count} StyleHub assets ready for this Whiteboard"
              description="Pending placement message"
              values={{
                count: pending.assetCount,
              }}
            />
          </Text>
        ) : (
          <Text>
            <FormattedMessage
              defaultMessage="No StyleHub assets are waiting for this Whiteboard."
              description="No pending placement message"
            />
          </Text>
        )}

        <Button
          variant="primary"
          disabled={
            busy || loading || !pending || !supported(addElementAtPoint)
          }
          onClick={placeAssets}
          stretch
        >
          {busy
            ? intl.formatMessage({
              defaultMessage: "Placing assets…",
              description: "Busy placement button",
            })
            : intl.formatMessage({
              defaultMessage: "Place assets",
              description: "Placement button",
            })}
        </Button>

        {!pending && !loading && (
          <Button
            variant="secondary"
            disabled={busy}
            onClick={loadPending}
            stretch
          >
            {intl.formatMessage({
              defaultMessage: "Check again",
              description: "Refresh pending placements button",
            })}
          </Button>
        )}

        {progress && <Text>{progress}</Text>}

        {summary && (
          <Text>
            <FormattedMessage
              defaultMessage="{placed} of {total} placed. {errors} errors."
              description="Placement summary"
              values={{
                placed: summary.placed,
                total: summary.total,
                errors: summary.failed + summary.ambiguous,
              }}
            />
          </Text>
        )}

        {error && <Text>{error}</Text>}

        {!supported(addElementAtPoint) && (
          <Text>
            <FormattedMessage
              defaultMessage="Open the selected Whiteboard to place these assets."
              description="Unsupported design warning"
            />
          </Text>
        )}
      </Rows>
    </div>
  );
};
