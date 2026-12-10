import unittest
from money import to_cents, format_eur, split_bill


class MoneyTests(unittest.TestCase):
    def test_to_cents_simple(self):
        self.assertEqual(to_cents("12.5"), 1250)

    def test_to_cents_rounding(self):
        self.assertEqual(to_cents("0.29"), 29)

    def test_to_cents_thousands(self):
        self.assertEqual(to_cents("1,234.50"), 123450)

    def test_format(self):
        self.assertEqual(format_eur(1250), "€12.50")

    def test_format_negative(self):
        self.assertEqual(format_eur(-5), "-€0.05")

    def test_split_even(self):
        self.assertEqual(split_bill(900, 3), [300, 300, 300])

    def test_split_uneven(self):
        self.assertEqual(split_bill(1000, 3), [334, 333, 333])


if __name__ == "__main__":
    unittest.main()
