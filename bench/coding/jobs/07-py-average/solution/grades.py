"""Average marks per student."""


def average(marks):
    if not marks:
        return None
    return round(sum(marks) / len(marks), 1)


def report(students):
    """students: dict of name -> list of marks. Returns lines like 'Ana: 14.5'."""
    lines = []
    for name, marks in students.items():
        avg = average(marks)
        lines.append(f"{name}: {'no marks yet' if avg is None else avg}")
    return lines


if __name__ == "__main__":
    print("\n".join(report({"Ana": [12, 17], "Rui": []})))
