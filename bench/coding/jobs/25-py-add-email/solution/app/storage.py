import json

from .models import Member


def to_dict(m):
    return {"name": m.name, "age": m.age, "email": m.email}


def from_dict(d):
    return Member(name=d["name"], age=int(d["age"]), email=d["email"])


def save(members, path):
    with open(path, "w", encoding="utf-8") as f:
        json.dump([to_dict(m) for m in members], f)


def load(path):
    with open(path, encoding="utf-8") as f:
        return [from_dict(d) for d in json.load(f)]
