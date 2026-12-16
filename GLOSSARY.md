# CustomCRM

An in-house CRM for a team of 100+ people, keeping track of the companies they do business with and the people who work there.

## Contacts

**Company**:
An organization the **Team** does business with or wants to; never the Team's own company.
_Avoid_: Account, Organization, Customer

**Contact person**:
Someone who works for exactly one **Company** and whom the **Team** deals with there; never a member of the Team.
_Avoid_: Employee, Person

**Relationship**:
What a **Company** is to the **Team**: **Prospect** (the Team wants them as a customer; they have not bought yet), **Customer** (they buy from the Team), **Partner** (they work with the Team without buying from it), **Former customer** (they used to buy and no longer do, but the Team still keeps in touch), **Supplier** (the Team buys from them) or **Former supplier** (the Team used to buy from them and no longer does). A Company may have several, such as Customer and Supplier, or none yet; every **User** sees the same ones. It is at most one of Prospect, Customer and Former customer, and at most one of Supplier and Former supplier. It says nothing about whether the Company is **Archived**.
_Avoid_: Status, Type, Category, Stage, Lead (say Prospect)

**Owner**:
A **User** who looks after a **Company** for the **Team**. A Company may have none, one or several, all equal. Being an Owner is not a **Role**: a **Member** or an **Admin** can be one.
_Avoid_: Account manager, Responsible, Assignee

**Archived**:
The state of a **Company**, **Contact person**, **Interaction** or **Follow-up** that has been removed from use but whose data is kept. Archiving a **Company** also archives its **Contact persons**, **Interactions** and **Follow-ups** that are not yet **Archived**. A **Contact person** is therefore archived either on their own or along with their **Company**.
_Avoid_: Deleted

**Restored**:
The state of an **Archived** **Company**, **Contact person**, **Interaction** or **Follow-up** that has been brought back into use. Restoring a **Company** also restores the **Contact persons**, **Interactions** and **Follow-ups** archived along with it, but not those archived on their own. A **Contact person** is always restored into an active **Company**.
_Avoid_: Unarchived, Undeleted

## Interactions

**Interaction**:
A call, meeting, email or other contact, or an attempt at one, between one or more **Users** and one or more named **Contact persons** of exactly one **Company**, at a given date and time. It is logged once and counts for every User who took part. Every Interaction is either **outgoing** (the team made contact) or **incoming** (the Contact person did), and either **reached** or **not reached** (a call nobody answered, a meeting nobody came to). An Interaction records what already happened, never what is planned. Contact with two Companies at once is two Interactions. An Interaction stays with the Company it took place with, even after a Contact person moves to another.
_Avoid_: Activity, Contact, Note, Touchpoint, Conversation

**Unanswered**:
The state of an outgoing **Interaction** that is an email, or a call that did not reach anyone, from the moment it happens until it is answered: by a later incoming Interaction that reached the team, of any kind, from any of the **Contact persons** it was aimed at, or by a **User** who took part marking it answered.
_Avoid_: Pending, Open, Awaiting reply

## Follow-ups

**Follow-up**:
The next contact the **Team** plans with exactly one **Company**, and with none, one or several of its **Contact persons**, due on a given day, for one or more **Users**. Its Users, the Company's **Owners** and **Admins** may mark it **Done** by hand, which can be undone, and it remembers who did; logging an **Interaction** never marks it Done. A Follow-up is either Done or not, and is **overdue** once its day has passed and it is not Done. A Follow-up is what is planned; the Interaction is what then happened. It has nothing to do with whether an Interaction is **Unanswered**.
_Avoid_: Task, To-do, Reminder, Next step, Planned interaction

## History

**History**:
The record of every change made to a **Company**, **Contact person**, **Interaction** or **Follow-up**: who made it, when, and what changed. Logging an Interaction is not a change to its Company, so it does not appear in the Company's History. Nobody can change or remove an entry once it is written.
_Avoid_: Audit trail, Log, Changelog

**Note**:
The optional explanation, by the **User** who did it, of why a **Company**, **Contact person**, **Interaction** or **Follow-up** was **Archived** or **Restored**, kept in its **History** entry for every **User** to read. A Contact person, Interaction or Follow-up archived or restored along with its Company shows the Company's Note.
_Avoid_: Comment, Reason, Remark

## Access

**Team**:
The people of the company this CRM belongs to who work with its **Companies**. Each of them becomes a **User** by signing in.
_Avoid_: Staff, Employees, Us

**User**:
A member of the **Team** who has signed in to the CRM.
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
The **Role** of a **User** who can also do what can't easily be undone, such as archiving, for every **Company**. An **Owner** can do the same for their own Companies.
_Avoid_: Superuser, Administrator
