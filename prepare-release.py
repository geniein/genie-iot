"""Normalize local files, ZIP or TAR without extracting archive paths."""
import json, os, shutil, stat, sys, tarfile, zipfile
src,dst=sys.argv[1:]
files=[]
total=0
def add(name,size,stream):
    global total
    total+=size
    if total>4*1024**3 or len(files)>=2048 or len(name)>220: raise ValueError("package limit")
    with stream:
        before=out.tell()
        shutil.copyfileobj(stream,out,1024**2)
        if out.tell()-before!=size: raise ValueError("file size")
    files.append(dict(name=name.removeprefix("./"),size=size))
with open(dst,'xb') as out:
    if src.lower().endswith('.zip'):
        with zipfile.ZipFile(src) as z:
            for item in z.infolist():
                if item.is_dir(): continue
                if stat.S_IFMT(item.external_attr >> 16) not in (0,stat.S_IFREG): raise ValueError("links not allowed")
                add(item.filename,item.file_size,z.open(item))
    elif src.lower().endswith(('.tar','.tgz','.tar.gz')):
        with tarfile.open(src,'r:*') as t:
            for item in t:
                if item.isdir(): continue
                if not item.isfile(): raise ValueError("links not allowed")
                add(item.name,item.size,t.extractfile(item))
    else:
        add(os.path.basename(src),os.path.getsize(src),open(src,'rb'))
print(json.dumps(files))
