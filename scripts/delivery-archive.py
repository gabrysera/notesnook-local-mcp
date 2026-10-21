#!/usr/bin/env python3
"""Deterministic delivery archives; no shell, account access or host commands."""
import gzip
import pathlib
import shutil
import sys
import tarfile


def pack(root, archive, name):
    def normalized(info):
        if not (info.isdir() or info.isfile()):
            raise ValueError('unsupported entry')
        info.uid = info.gid = info.mtime = 0
        info.uname = info.gname = ''
        info.mode &= 0o777
        info.pax_headers = {}
        return info

    with open(archive, 'xb') as output:
        with gzip.GzipFile(filename='', mode='wb', fileobj=output, mtime=0) as compressed:
            with tarfile.open(fileobj=compressed, mode='w', format=tarfile.PAX_FORMAT, dereference=True) as tar:
                tar.add(root, arcname=name, recursive=True, filter=normalized)


def extract(archive, destination, name):
    destination = pathlib.Path(destination)
    with tarfile.open(archive, 'r:gz') as tar:
        members = tar.getmembers()
        seen = set()
        for member in members:
            parts = pathlib.PurePosixPath(member.name).parts
            if (not parts or parts[0] != name or member.name.startswith('/')
                    or '..' in parts or parts in seen
                    or not (member.isdir() or member.isfile())
                    or (len(parts) == 1 and not member.isdir())):
                raise ValueError('unsafe archive')
            seen.add(parts)
        if (name,) not in seen:
            raise ValueError('missing root')
        for member in members:
            target = destination.joinpath(*pathlib.PurePosixPath(member.name).parts)
            if member.isdir():
                target.mkdir(parents=True, exist_ok=True)
            else:
                target.parent.mkdir(parents=True, exist_ok=True)
                with tar.extractfile(member) as source, target.open('xb') as output:
                    shutil.copyfileobj(source, output)
                target.chmod(member.mode & 0o777)


if __name__ == '__main__':
    try:
        action, first, second, name = sys.argv[1:]
        if action == 'pack':
            pack(first, second, name)
        elif action == 'extract':
            extract(first, second, name)
        else:
            raise ValueError('unknown action')
    except Exception:
        print('EXPORT_ARCHIVE_FAILED', file=sys.stderr)
        sys.exit(1)
