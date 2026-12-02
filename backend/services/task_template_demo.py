"""A small demo board for an empty Task Template: one space, three boards, twelve tasks.

It shows every state a task can be in (each status, priority, overdue / today / later /
no date, tags, subtasks two levels deep, checklists, traffic lights, notes, a long name),
so a design tried on the template can be judged on real-looking data. Template only:
it is added to the template's own JSON and never reaches Task Management.
"""
from datetime import date, datetime, timedelta, timezone

DEMO_MARK = "demoSeeded"  # set once the demo is added, so a later empty board stays empty

SPACE = {"id": "demo-space", "title": "Demo Team", "color": "#7B68EE"}
BOARDS = [("demo-photos", "Product Photos", "#7B68EE"), ("demo-ads", "Ad Creatives", "#FDAB3D"), ("demo-web", "Website Updates", "#00C875")]
TODO = {"id": "list-todo", "title": "TODO", "color": "#87909E", "space_id": None, "folder_id": None}


def _step(sid: str, text: str, done: bool = False, **more) -> dict:
    return {"id": sid, "text": text, "done": done, **more}


def _check(cid: str, text: str, done: bool = False) -> dict:
    return {"id": cid, "text": text, "done": done}


# board, name, status, priority, due (days from today; None = no date), person (index; None = nobody), extras
TASKS = [
    ("demo-photos", "Shoot new arrivals: red satin maxi dress (front, back, detail)", "Working on it", "High", 0, 0, {
        "tags": ["photo", "new-arrival"],
        "steps": [_step("s1", "Steam and prep the dress", True), _step("s2", "Front shot", True), _step("s3", "Back shot"), _step("s4", "Detail close-ups")],
        "checklist": [_check("c1", "Colour checked against the swatch", True), _check("c2", "Tags removed before the shoot")]}),
    ("demo-photos", "Retouch 24 images for the Spring lookbook", "Open", "Medium", 3, 1, {
        "tags": ["retouch"],
        "steps": [_step("s1", "Batch 1: 12 images", subtasks=[_step("s1a", "Skin and fabric clean-up", True), _step("s1b", "Colour match")]),
                  _step("s2", "Batch 2: 12 images")]}),
    ("demo-photos", "Re-shoot sequin mini: lighting was too warm on the first set", "Stuck", "Urgent", -2, 0, {
        "tags": ["re-shoot"], "next_action": "Ask the warehouse for the second sample",
        "traffic_lights": [{"id": "t1", "text": "Waiting on sample", "color": "#FDAB3D"}, {"id": "t2", "text": "Studio booked", "color": "#00C875"}]}),
    ("demo-photos", "Upload final photos to Shopify and Pic Bank", "Done", "Low", -1, 2, {"tags": ["shopify"]}),
    ("demo-photos", "Ghost-mannequin set for 8 bridesmaid dresses in the new colourways: dusty rose, sage, champagne and navy",
     "Open", "", None, None, {}),
    ("demo-ads", "Meta carousel: Black Friday prom collection (5 cards)", "Working on it", "Urgent", 1, 1, {
        "tags": ["meta", "black-friday"],
        "steps": [_step("s1", "Pick 5 hero dresses", True), _step("s2", "Design the cards", priority="High"), _step("s3", "Write the captions")]}),
    ("demo-ads", "Write 3 headline options for the holiday video ad", "Open", "Medium", 5, 3, {"tags": ["copy"]}),
    ("demo-ads", "Resize the winning ad to 9:16 for Stories and Reels", "Done", "Low", None, 2, {}),
    ("demo-ads", "Review last week's ad results and pick the next test", "Open", "High", -1, 3, {
        "note": "Compare CTR and ROAS for the 4 live ads; keep the top 2.",
        "notes": [{"id": "n1", "title": "Ideas to test", "body": "Price in the first line; a size-inclusive model; a short try-on video."}]}),
    ("demo-web", "Update the size chart on all evening gowns", "Working on it", "Medium", 7, 2, {
        "checklist": [_check("c1", "Long gowns", True), _check("c2", "Short gowns", True), _check("c3", "Plus sizes"), _check("c4", "Check on mobile")]}),
    ("demo-web", "Fix the broken links in the footer", "Stuck", "High", 0, 0, {"tags": ["bug"]}),
    ("demo-web", "Homepage banner for the holiday sale", "Open", "Low", None, None, {"tags": ["banner", "design"]}),
]


def with_demo(state: dict, people: list[str], today: date) -> dict:
    """The state with the demo board added; whatever is already there stays as it is."""
    out = {**state}
    lists = list(out.get("lists") or [])
    taken = {str(item.get("title", "")).strip().lower() for item in lists}
    if "todo" not in taken:  # deleted boards' tasks land in TODO, as in Task Management
        lists.insert(0, {**TODO, "position": 0})
    titles = {}
    for board_id, title, color in BOARDS:
        name = title if title.lower() not in taken else f"{title} (Demo)"
        titles[board_id] = name
        lists.append({"id": board_id, "title": name, "position": len(lists), "color": color, "space_id": SPACE["id"], "folder_id": None, "icon": None, "icon_color": None})
    out["lists"] = [{**item, "position": index} for index, item in enumerate(lists)]
    out["spaces"] = [*(out.get("spaces") or []), {**SPACE, "position": len(out.get("spaces") or [])}]

    stamp = datetime.now(timezone.utc).isoformat()
    next_id = int(out.get("nextId") or 1001)
    tasks = list(out.get("tasks") or [])
    for board_id, name, status, priority, due, person, extra in TASKS:
        task = {
            "id": next_id, "source": "team", "image_label": name, "board_list": titles[board_id], "status_id": None,
            "manual_status": status, "status": "in_progress", "priority": priority, "priority_id": None,
            "assigned_user": people[person % len(people)] if person is not None and people else None,
            "start_date": None, "end_date": None, "due_date": (today + timedelta(days=due)).isoformat() if due is not None else None,
            "style": None, "content_type": None, "note": extra.get("note"), "progress": 0, "steps": [], "steps_total": 0, "steps_done": 0,
            "stage_rejected": False, "tags": extra.get("tags", []), "created_by": None, "created_at": stamp, "updated_at": stamp,
            "next_action": extra.get("next_action"), "traffic_lights": extra.get("traffic_lights", []), "notes": extra.get("notes", []),
        }
        tasks.append({"task": task, "steps": extra.get("steps", []), "checklist": extra.get("checklist", []),
                      "files": {"source": [], "images": [], "videos": []}, "approvals": {}, "activity": []})
        next_id += 1
    out.update(tasks=tasks, nextId=next_id, **{DEMO_MARK: True})
    out.setdefault("folders", [])
    return out
