def letter(score):
    if score < 0 or score > 100:
        raise ValueError("score must be 0 to 100")
    if score >= 90:
        return "A"
    if score >= 80:
        return "B"
    if score >= 70:
        return "C"
    if score >= 60:
        return "D"
    return "F"


class Gradebook:
    def __init__(self):
        self.scores = {}

    def add(self, name, score):
        self.scores[name] = score

    def get(self, name):
        return self.scores.get(name)

    def summary(self):
        if not self.scores:
            return {"average": None, "best": None, "letters": {}}
        best = None
        for name, s in self.scores.items():
            if best is None or s > self.scores[best]:
                best = name
        letters = {}
        for s in self.scores.values():
            l = letter(s)
            letters[l] = letters.get(l, 0) + 1
        avg = round(sum(self.scores.values()) / len(self.scores), 1)
        return {"average": avg, "best": best, "letters": letters}
