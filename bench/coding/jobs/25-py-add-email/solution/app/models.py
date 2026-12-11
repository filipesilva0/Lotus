from dataclasses import dataclass


@dataclass
class Member:
    name: str
    age: int
    email: str

    def __post_init__(self):
        self.name = self.name.strip()
        self.email = self.email.strip().lower()
