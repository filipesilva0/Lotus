SHIPPING = 4.99
FREE_SHIPPING_FROM = 50


def totals(cart):
    subtotal = cart.subtotal()
    shipping = 0 if subtotal >= FREE_SHIPPING_FROM else SHIPPING
    return {"subtotal": subtotal, "discount": 0, "shipping": shipping, "total": round(subtotal + shipping, 2)}
