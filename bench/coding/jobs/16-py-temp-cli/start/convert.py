import argparse


def convert(value, from_unit, to_unit):
    if from_unit == to_unit:
        return round(value, 2)
    if from_unit == "c" and to_unit == "f":
        return round(value * 9 / 5 + 32, 2)
    if from_unit == "f" and to_unit == "c":
        return round((value - 32) * 5 / 9, 2)
    raise ValueError(f"can't convert {from_unit} to {to_unit}")


def main():
    p = argparse.ArgumentParser(description="Convert temperatures")
    p.add_argument("value", type=float)
    p.add_argument("--from", dest="src", choices=["c", "f"], required=True)
    p.add_argument("--to", dest="dst", choices=["c", "f"], required=True)
    a = p.parse_args()
    print(convert(a.value, a.src, a.dst))


if __name__ == "__main__":
    main()
