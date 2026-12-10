import csv
import statistics
import sys


def is_number(s):
    try:
        float(s)
        return True
    except ValueError:
        return False


def main(path):
    try:
        with open(path, newline="", encoding="utf-8") as f:
            rows = list(csv.reader(f))
    except OSError as e:
        print(f"Error: can't read {path}: {e}")
        sys.exit(1)
    if not rows:
        return
    head, body = rows[0], rows[1:]
    for i, name in enumerate(head):
        vals = [r[i].strip() for r in body if i < len(r) and r[i].strip() != ""]
        if not vals or not all(is_number(v) for v in vals):
            continue
        nums = [float(v) for v in vals]
        print(f"{name}: count={len(nums)} mean={round(statistics.mean(nums), 2)} median={round(statistics.median(nums), 2)} min={min(nums)} max={max(nums)}")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        print("Error: usage: python stats.py file.csv")
        sys.exit(1)
    main(sys.argv[1])
