from collections import Counter


def count_words(text):
    return Counter(text.split())


def top_words(text, n=3):
    counts = count_words(text)
    return counts.most_common(n)
