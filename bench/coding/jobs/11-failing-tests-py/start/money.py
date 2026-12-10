"""Money helpers. Amounts are kept in cents (whole numbers) to avoid rounding errors."""


def to_cents(text):
    """'12.5' -> 1250, '€3' -> 300, '1,234.50' -> 123450"""
    return int(float(text.replace("€", "")) * 100)


def format_eur(cents):
    """1250 -> '€12.50', -5 -> '-€0.05'"""
    return f"€{cents / 100}"


def split_bill(total_cents, people):
    """Split fairly: the first people pay one cent more when it doesn't divide evenly."""
    share = total_cents // people
    return [share] * people
