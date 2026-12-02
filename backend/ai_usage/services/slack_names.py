"""Resolve labels from the user-provided ID map; never merge usage identities."""
import json
import re

SLACK_ID = re.compile(r"U[A-Z0-9]+")


def load_slack_names(settings):
    path=settings.slack_name_map or settings.data_dir/'slack-id-to-name.json'
    if not path.exists():
        return {},None

    def unique_object(pairs):
        values={}
        for key,value in pairs:
            if key in values:
                raise ValueError('Duplicate ID')
            values[key]=value
        return values

    try:
        values=json.loads(path.read_text(encoding='utf-8-sig'),object_pairs_hook=unique_object)
        if not isinstance(values,dict) or any(not isinstance(key,str) or not SLACK_ID.fullmatch(key) or not isinstance(value,str) or not value.strip() for key,value in values.items()):
            raise ValueError('Expected Slack ID to display-name entries')
        return {key:value.strip() for key,value in values.items()},None
    except (OSError,ValueError):
        return {},'The Slack ID name map could not be read. Original API names and unresolved IDs are shown instead.'
