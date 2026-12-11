"""Money helpers. Amounts are kept in cents (whole numbers) to avoid rounding errors."""
from decimal import Decimal


def to_cents(text):
    """'12.5' -> 1250, '€3' -> 300, '1,234.50' -> 123450"""
    clean = text.replace("€", "").replace(",", "").strip()
    return int((Decimal(clean) * 100).quantize(Decimal("1")))


def format_eur(cents):
    """1250 -> '€12.50', -5 -> '-€0.05'"""
    sign = "-" if cents < 0 else ""
    cents = abs(cents)
    return f"{sign}€{cents // 100}.{cents % 100:02d}"


def split_bill(total_cents, people):
    """Split fairly: the first people pay one cent more when it doesn't divide evenly."""
    share, extra = divmod(total_cents, people)
    return [share + 1 if i < extra else share for i in range(people)]
