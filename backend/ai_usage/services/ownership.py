"""Explicit admin ownership assignments; never infer owners from similar titles."""
import json
import os
import threading
from datetime import datetime, timezone
from pydantic import BaseModel, Field

class OwnershipInput(BaseModel):
    source_id: str = Field(pattern=r'^(viktor:thread:[A-Za-z0-9_-]+|grok:routine:[a-f0-9]{64})$', max_length=160)
    person: str = Field(max_length=120)

class OwnershipStore:
    def __init__(self, data_dir):
        self.path = data_dir / 'activity-owners.json'
        self.lock = threading.RLock()

    def read(self):
        with self.lock:
            return json.loads(self.path.read_text(encoding='utf-8')) if self.path.exists() else {}

    def save(self, assignment):
        with self.lock:
            records = self.read()
            person = assignment.person.strip()
            if person:
                records[assignment.source_id] = {'person': person, 'updated_at': datetime.now(timezone.utc).isoformat()}
            else:
                records.pop(assignment.source_id, None)
            self.path.parent.mkdir(parents=True, exist_ok=True)
            temp = self.path.with_suffix('.tmp')
            temp.write_text(json.dumps(records, ensure_ascii=False), encoding='utf-8')
            os.replace(temp, self.path)
            return {'saved': True}

    def apply(self, rows):
        assignments = self.read()
        return [{**row, **({'person': assignments[row['id']]['person'], 'owner_source': 'manual_assignment'} if row['id'] in assignments else {})} for row in rows]
