import argparse
import sys

UNITS = ["c", "f", "k"]


def to_c(value, unit):
    if unit == "c":
        return value
    if unit == "f":
        return (value - 32) * 5 / 9
    if unit == "k":
        return value - 273.15
    raise ValueError(f"unknown unit {unit}")


def from_c(value, unit):
    if unit == "c":
        return value
    if unit == "f":
        return value * 9 / 5 + 32
    if unit == "k":
        return value + 273.15
    raise ValueError(f"unknown unit {unit}")


def convert(value, from_unit, to_unit):
    c = to_c(value, from_unit)
    if c < -273.15 - 1e-9:
        raise ValueError("below absolute zero")
    return round(from_c(c, to_unit), 2)


def main():
    p = argparse.ArgumentParser(description="Convert temperatures")
    p.add_argument("value", type=float)
    p.add_argument("--from", dest="src", choices=UNITS, required=True)
    p.add_argument("--to", dest="dst", choices=UNITS, required=True)
    a = p.parse_args()
    try:
        print(convert(a.value, a.src, a.dst))
    except ValueError as e:
        print(f"Error: {e}")
        sys.exit(1)


if __name__ == "__main__":
    main()
