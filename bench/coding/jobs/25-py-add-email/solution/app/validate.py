def validate(member):
    if not member.name:
        raise ValueError("name is required")
    if member.age < 0 or member.age > 130:
        raise ValueError("age must be 0 to 130")
    email = member.email
    if email.count("@") != 1 or "." not in email.split("@")[1]:
        raise ValueError("email is not valid")
    return True
