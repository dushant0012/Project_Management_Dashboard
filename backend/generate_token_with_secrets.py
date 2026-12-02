import json
import os
import sys
from pathlib import Path
from google_auth_oauthlib.flow import InstalledAppFlow

SCOPES = ["https://www.googleapis.com/auth/content"]
HERE = Path(__file__).resolve().parent
TOKEN_PATH = HERE / "errorsheet" / "token.json"

def main():
    if not TOKEN_PATH.exists():
        print(f"Error: Token file not found at {TOKEN_PATH}")
        sys.exit(1)

    with open(TOKEN_PATH, 'r') as f:
        token_data = json.load(f)

    client_id = token_data.get("client_id")
    client_secret = token_data.get("client_secret")

    if not client_id or not client_secret:
        print("Error: Could not find client_id or client_secret in token.json")
        sys.exit(1)

    # Create client config dictionary in the format google-auth expects
    client_config = {
        "installed": {
            "client_id": client_id,
            "client_secret": client_secret,
            "auth_uri": "https://accounts.google.com/o/oauth2/auth",
            "token_uri": "https://oauth2.googleapis.com/token",
            "redirect_uris": ["http://localhost"]
        }
    }

    print("==========================================================")
    print("      Google Merchant Center OAuth Token Generator        ")
    print("==========================================================")
    print("A browser window will open shortly on your computer.")
    print("Please select your Google Account and approve the permissions.")
    print("==========================================================")

    try:
        flow = InstalledAppFlow.from_client_config(client_config, SCOPES)
        creds = flow.run_local_server(
            port=0,
            access_type="offline",
            prompt="consent"
        )
        
        # Merge credentials into token.json
        new_token_data = json.loads(creds.to_json())
        new_token_data["client_id"] = client_id
        new_token_data["client_secret"] = client_secret

        with open(TOKEN_PATH, 'w') as f:
            json.dump(new_token_data, f, indent=2)

        print("\n✅ Success! Fresh GMC token generated and saved.")
        print(f"Token saved to: {TOKEN_PATH}")
    except Exception as e:
        print(f"\n❌ Failed to generate token: {e}")
        sys.exit(1)

if __name__ == "__main__":
    main()
