def validate(member):
    if not member.name:
        raise ValueError("name is required")
    if member.age < 0 or member.age > 130:
        raise ValueError("age must be 0 to 130")
    return True
