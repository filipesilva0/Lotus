"""Average marks per student."""


def average(marks):
    return round(sum(marks) / len(marks), 1)


def report(students):
    """students: dict of name -> list of marks. Returns lines like 'Ana: 14.5'."""
    lines = []
    for name, marks in students.items():
        lines.append(f"{name}: {average(marks)}")
    return lines


if __name__ == "__main__":
    print("\n".join(report({"Ana": [12, 17], "Rui": []})))
