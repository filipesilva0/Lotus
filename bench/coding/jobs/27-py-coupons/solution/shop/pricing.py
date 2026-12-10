SHIPPING = 4.99
FREE_SHIPPING_FROM = 50


def totals(cart):
    subtotal = cart.subtotal()
    c = getattr(cart, "coupon", None)
    discount = round(subtotal * c["percent"] / 100, 2) if c else 0
    free = c["free_shipping"] if c else False
    shipping = 0 if free or subtotal >= FREE_SHIPPING_FROM else SHIPPING
    return {"subtotal": subtotal, "discount": discount, "shipping": shipping, "total": round(subtotal - discount + shipping, 2)}
