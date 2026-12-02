import sqlite3
conn = sqlite3.connect('app.db')
conn.row_factory = sqlite3.Row

print("=== ALL TAGS ===")
rows = conn.execute("SELECT id, name, normalized_name, usage_count FROM tags ORDER BY id DESC LIMIT 20").fetchall()
for r in rows:
    print(dict(r))

print("\n=== IMAGE_TAGS ===")
rows = conn.execute("SELECT it.drive_file_id, it.connection_key, t.name FROM image_tags it JOIN tags t ON t.id = it.tag_id ORDER BY it.id DESC LIMIT 30").fetchall()
for r in rows:
    print(dict(r))

conn.close()
