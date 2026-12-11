from .coupons import find_coupon


class Cart:
    def __init__(self):
        self.items = []  # (name, price, qty)
        self.coupon = None

    def add(self, name, price, qty=1):
        self.items.append((name, price, qty))

    def subtotal(self):
        return round(sum(p * q for _, p, q in self.items), 2)

    def apply_coupon(self, code):
        c = find_coupon(code)
        if c is None:
            raise ValueError(f"unknown code {code}")
        self.coupon = c
