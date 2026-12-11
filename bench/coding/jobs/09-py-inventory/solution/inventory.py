class Inventory:
    def __init__(self):
        self.stock = {}

    def add(self, item, qty):
        if qty <= 0:
            raise ValueError("amount must be more than zero")
        self.stock[item] = self.stock.get(item, 0) + qty

    def remove(self, item, qty):
        if qty <= 0:
            raise ValueError("amount must be more than zero")
        have = self.stock.get(item, 0)
        if qty > have:
            raise ValueError(f"only {have} {item} in stock")
        self.stock[item] = have - qty

    def count(self, item):
        return self.stock.get(item, 0)
