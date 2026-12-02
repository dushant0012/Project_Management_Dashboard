import json
import os
import sys

if sys.platform == "win32":
    try:
        sys.stdout.reconfigure(encoding="utf-8")
        sys.stderr.reconfigure(encoding="utf-8")
    except Exception:
        pass

# Import the error extraction and excel saving functions from your main script
try:
    from gmc_extract_errors_updated import extract_errors, save_to_excel, MERCHANT_ID
except ImportError:
    print("❌ Could not import from gmc_extract_errors_updated.py. Make sure you are running this in the errorsheet folder.")
    sys.exit(1)

def main():
    checkpoint_file = f"gmc_checkpoint_{MERCHANT_ID}_updated.json"
    
    if not os.path.exists(checkpoint_file):
        print(f"❌ No checkpoint file found at {checkpoint_file}!")
        print("   There is no data to convert.")
        sys.exit(1)
        
    print(f"📂 Loading data from {checkpoint_file}...")
    try:
        with open(checkpoint_file, "r", encoding="utf-8") as f:
            data = json.load(f)
    except Exception as e:
        print(f"❌ Failed to load JSON: {e}")
        sys.exit(1)
        
    statuses = data.get("statuses", [])
    if not statuses:
        print("⚠️  No product statuses found in the checkpoint.")
        sys.exit(1)
        
    print(f"✅ Found {len(statuses)} products in the checkpoint.")
    print("🔍 Analyzing issues...")
    
    report = extract_errors(statuses, MERCHANT_ID)
    
    xlsx_path = f"gmc_errors_{MERCHANT_ID}.xlsx"
    print(f"💾 Saving to {xlsx_path}...")
    
    save_to_excel(report, xlsx_path)
    
    # Save to CSV for the dashboard
    csv_path = f"gmc_errors_{MERCHANT_ID}.csv"
    print(f"💾 Saving dashboard CSV to {csv_path}...")
    try:
        import pandas as pd
        df = pd.read_excel(xlsx_path, sheet_name="Product Issues")
        df.to_csv(csv_path, index=False)
        print(f"✅ Dashboard CSV saved successfully!")
    except Exception as e:
        print(f"⚠️ Failed to save CSV: {e}")

    print("🎉 Done! Your Excel and CSV files are ready.")

if __name__ == "__main__":
    main()
