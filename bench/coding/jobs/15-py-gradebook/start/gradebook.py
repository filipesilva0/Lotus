class Gradebook:
    def __init__(self):
        self.scores = {}

    def add(self, name, score):
        self.scores[name] = score

    def get(self, name):
        return self.scores.get(name)
