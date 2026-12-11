class Cart:
    def __init__(self):
        self.items = []  # (name, price, qty)

    def add(self, name, price, qty=1):
        self.items.append((name, price, qty))

    def subtotal(self):
        return round(sum(p * q for _, p, q in self.items), 2)
