COUPONS = {
    "SAVE10": {"code": "SAVE10", "percent": 10, "free_shipping": False},
    "FREESHIP": {"code": "FREESHIP", "percent": 0, "free_shipping": True},
}


def find_coupon(code):
    return COUPONS.get(str(code).strip().upper())
