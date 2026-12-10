from dataclasses import dataclass


@dataclass
class Member:
    name: str
    age: int

    def __post_init__(self):
        self.name = self.name.strip()
