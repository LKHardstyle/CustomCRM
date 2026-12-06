# CustomCRM

An in-house CRM for a team of 100+ people, keeping track of the companies they do business with and the people who work there.

## Contacts

**Company**:
An organization the team does business with or wants to.
_Avoid_: Account, Organization, Customer

**Contact person**:
Someone who works for exactly one **Company** and whom the team deals with there.
_Avoid_: Employee, Person

**Archived**:
The state of a **Company** or **Contact person** that has been removed from use but whose data is kept. Archiving a **Company** archives its **Contact persons**.
_Avoid_: Deleted

## Access

**User**:
A member of the team who signs in to the CRM.
_Avoid_: Account, Member, Staff, Employee

**Deactivated**:
The state of a **User** who no longer has access to the CRM but is still remembered as the person behind their past work. A **Deactivated** User becomes active again by signing in once they have access again.
_Avoid_: Archived, Deleted, Disabled

**Role**:
What a **User** is allowed to do in the CRM. Every **User** has exactly one: **Member** or **Admin**.
_Avoid_: Permission level, Group

**Member**:
The **Role** of a **User** who works with **Companies** and **Contact persons** day to day.
_Avoid_: Normal user, Standard user

**Admin**:
The **Role** of a **User** who can also do what can't easily be undone, such as archiving.
_Avoid_: Superuser, Administrator
