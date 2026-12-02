"""Import the ShipStation recipient export into app.db.

    cd backend
    python import_recipient_profiles.py /path/to/recipient_profiles.csv

Run it again with a newer export to replace the stored profiles. W List Customer
Details and Extra Customer Details read them by email when a popup opens.
"""
import sys

from services.recipient_profiles import InvalidRecipientFile, import_csv


def main(argv: list[str]) -> int:
    if len(argv) != 2:
        print(__doc__.strip())
        return 2
    try:
        result = import_csv(argv[1])
    except (InvalidRecipientFile, OSError) as exc:
        print(f"Import refused, stored profiles unchanged: {exc}")
        return 1
    print(f"Imported {result['rows_stored']:,} recipient profiles in {result['seconds']}s; "
          f"{result['matched_customers']:,} W List records match by email.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
