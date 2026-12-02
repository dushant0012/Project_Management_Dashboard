import sqlite3
import csv
import sys

def main():
    db_path = 'backend/app.db'
    output_file = 'messaging_engagement.csv'
    fallback_file = 'messaging_engagement_new.csv'
    
    print(f"Connecting to database: {db_path}...")
    try:
        conn = sqlite3.connect(db_path)
        cursor = conn.cursor()
        
        # Query all rows from klaviyo_message_performance
        query = """
        SELECT 
            id, date, message_type, message_name, subject_line, 
            delivered, open_rate_pct, click_rate_pct, unsubscribe_rate_pct, 
            revenue_generated, bounced, spam_complaints 
        FROM klaviyo_message_performance
        ORDER BY date DESC
        """
        cursor.execute(query)
        rows = cursor.fetchall()
        
        print(f"Retrieved {len(rows)} email marketing records.")
        conn.close()
    except Exception as e:
        print("An error occurred during database read:", e)
        return

    # Helper function to write to csv
    def write_to_csv(filename):
        with open(filename, "w", newline="", encoding="utf-8-sig") as f:
            writer = csv.writer(f)
            writer.writerow([
                "Campaign ID", "Title", "Subject Line", "Date", "Channel / Type", 
                "Revenue Generated", "Delivered / Impressions", "Unique Opens", "Unique Clicks", 
                "Unsubscribes", "Spam Complaints", "Bounces / Fails"
            ])
            
            for r in rows:
                msg_id = f"klaviyo_{r[0]}"
                date_str = r[1]
                msg_type = r[2] or "Campaign"
                title = r[3] or "No Title"
                subject = r[4] or ""
                delivered = int(r[5] or 0)
                open_pct = float(r[6] or 0.0)
                click_pct = float(r[7] or 0.0)
                unsub_pct = float(r[8] or 0.0)
                revenue = float(r[9] or 0.0)
                bounced = int(r[10] or 0)
                complaints = int(r[11] or 0)
                
                # Calculate counts from percentages
                opens = int(round(delivered * open_pct / 100.0)) if delivered > 0 else 0
                clicks = int(round(delivered * click_pct / 100.0)) if delivered > 0 else 0
                unsubscribes = int(round(delivered * unsub_pct / 100.0)) if delivered > 0 else 0
                
                writer.writerow([
                    msg_id,
                    title,
                    subject,
                    date_str,
                    f"Email ({msg_type})",
                    f"${revenue:,.2f}",
                    delivered,
                    opens,
                    clicks,
                    unsubscribes,
                    complaints,
                    bounced
                ])

    print(f"Writing data to '{output_file}'...")
    try:
        write_to_csv(output_file)
        print(f"Successfully generated populated CSV file: '{output_file}'!")
    except PermissionError:
        print(f"Permission denied on '{output_file}' (likely open in Excel). Trying fallback file '{fallback_file}'...")
        try:
            write_to_csv(fallback_file)
            print(f"Successfully generated populated fallback CSV file: '{fallback_file}'!")
        except Exception as e:
            print("Failed to write to fallback file:", e)
    except Exception as e:
        print("An error occurred during database export:", e)

if __name__ == "__main__":
    main()
