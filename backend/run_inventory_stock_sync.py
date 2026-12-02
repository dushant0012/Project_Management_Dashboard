"""Run the same persisted inventory scheduler independently of the API process."""
import argparse
import time

from services.inventory_sync import sync_due_stores


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description='Refresh all configured warehouse stock in the local database.')
    parser.add_argument('--watch', action='store_true', help='Keep checking for due three-hour syncs; no overlapping store runs.')
    args = parser.parse_args()
    while True:
        try:
            sync_due_stores()
        except Exception as exc:
            if not args.watch:
                raise
            print(f'[InventoryStock] Scheduler retry after {type(exc).__name__}', flush=True)
        if not args.watch:
            break
        time.sleep(60)
