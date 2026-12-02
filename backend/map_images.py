import os
import re
import shutil

source_dir = r'C:\Users\DELL\OneDrive\Attachments\Desktop\interview\webvory\claude\missing images'
target_base = r'C:\Users\DELL\webvory_project\Product_Management_dashboard_db\frontend\public\campaign-images'

def slugify(text):
    text = str(text).lower()
    text = re.sub(r'[^a-z0-9]+', '-', text)
    return text.strip('-')

files = os.listdir(source_dir)
manifest_additions = {'tdo': {}, 'wdo': {}, 'kos': {}, 'im': {}}

for f in files:
    if f == 'Welcome New Custom - klaviyo.png':
        src = os.path.join(source_dir, f)
        dst = r'C:\Users\DELL\webvory_project\Product_Management_dashboard_db\backend\uploads\klaviyo-previews\VXbxtz.jpg'
        shutil.copy2(src, dst)
        print(f'Copied flow image to {dst}')
        continue
        
    store = None
    base_name = f.rsplit('.', 1)[0]
    
    if ' - tdo' in base_name.lower() or '-tdo' in base_name.lower():
        store = 'tdo'
        base_name = re.sub(r'(?i)\s*-\s*tdo$', '', base_name)
    elif ' - wdo' in base_name.lower() or '-wdo' in base_name.lower():
        store = 'wdo'
        base_name = re.sub(r'(?i)\s*-\s*wdo$', '', base_name)
    elif ' - kos' in base_name.lower() or '-kos' in base_name.lower():
        store = 'kos'
        base_name = re.sub(r'(?i)\s*-\s*kos$', '', base_name)
    elif ' - im' in base_name.lower() or '-im' in base_name.lower():
        store = 'im'
        base_name = re.sub(r'(?i)\s*-\s*im$', '', base_name)
    
    if not store:
        if 'Get a Free Product' in base_name:
            store = 'tdo'
        elif 'Pick up where you left' in base_name or 'We\'re happy to see you' in base_name:
            store = 'im'
            
    if store:
        slug = slugify(base_name)
        ext = f.rsplit('.', 1)[1]
        
        store_dir = os.path.join(target_base, store)
        os.makedirs(store_dir, exist_ok=True)
        
        new_filename = f'{slug}.{ext}'
        src = os.path.join(source_dir, f)
        dst = os.path.join(store_dir, new_filename)
        
        shutil.copy2(src, dst)
        manifest_additions[store][slug] = f'/campaign-images/{store}/{new_filename}'
        print(f'Copied {f} -> {dst}')

print('\nManifest Additions:')
for store, items in manifest_additions.items():
    print(f'  {store}:')
    for slug, path in items.items():
        print(f'    "{slug}": "{path}",')
