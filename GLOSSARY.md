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
The state of a **Company** or **Contact person** that has been removed from use but whose data is kept. Archiving a **Company** also archives its **Contact persons** who are not yet **Archived**. A **Contact person** is therefore archived either on their own or along with their **Company**.
_Avoid_: Deleted

**Restored**:
The state of an **Archived** **Company** or **Contact person** that has been brought back into use. Restoring a **Company** also restores the **Contact persons** archived along with it, but not those archived on their own. A **Contact person** is always restored into an active **Company**.
_Avoid_: Unarchived, Undeleted

## Interactions

**Interaction**:
A call, meeting, email or other contact the team had with one or more **Contact persons** of one **Company**, including an attempt that reached nobody. It is logged once and counts for every **User** who took part. It stays with its Company when a Contact person moves to another one.
_Avoid_: Activity, Contact, Note, Log entry

## History

**History**:
The record of every change made to a **Company** or **Contact person**: who made it, when, and what changed. Nobody can change or remove an entry once it is written.
_Avoid_: Audit trail, Log, Changelog

**Note**:
An **Admin**'s optional explanation of why a **Company** or **Contact person** was **Archived** or **Restored**, kept in its **History** entry for every **User** to read. A Contact person archived or restored along with their Company shows the Company's Note.
_Avoid_: Comment, Reason, Remark

## Access

**User**:
A member of the team who signs in to the CRM.
_Avoid_: Account, Member, Staff, Employee

**Deactivated**:
The state of a **User** who has lost access to the CRM (disabled or deleted in Entra, unassigned from the app, or removed from the CRM group) but is still remembered as the person behind their past work. A **Deactivated** User becomes active again by signing in once they have access again.
_Avoid_: Archived, Deleted, Disabled

**Session**:
One signed-in browser of a **User**, which ends when the User signs out, after an hour without activity, when Entra asks the User to sign in again, or when the User is **Deactivated**. A User can have several at once.
_Avoid_: Login, Sign-in (that is the act of starting one)

**Role**:
What a **User** is allowed to do in the CRM. Every **User** has exactly one: **Member** or **Admin**.
_Avoid_: Permission level, Group

**Member**:
The **Role** of a **User** who works with **Companies** and **Contact persons** day to day.
_Avoid_: Normal user, Standard user

**Admin**:
The **Role** of a **User** who can also do what can't easily be undone, such as archiving.
_Avoid_: Superuser, Administrator
