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
What a **Company** is to the **Team**: **Prospect** (the Team wants them as a customer; they have not bought yet), **Customer** (they buy from the Team), **Partner** (they work with the Team without buying from it), **Former customer** (they used to buy and no longer do, but the Team still keeps in touch), **Supplier** (the Team buys from them) or **Former supplier** (the Team used to buy from them and no longer does). A Company may have several, such as Customer and Supplier, or none yet; every **User** sees the same ones. It is at most one of Prospect, Customer and Former customer, and at most one of Supplier and Former supplier. Relationships follow from the Company's **Deals** and **Contracts** and are never set by hand: a Company is a Prospect while it has an open Deal and has never had a sales Contract, a Customer while a sales Contract is running and a Former customer once none is; a Supplier while a supplier Contract is running and a Former supplier once none is; a Partner while a partnership Contract is running. Losing its last open Deal leaves a Prospect with no sales Relationship. It says nothing about whether the Company is **Archived**.
_Avoid_: Status, Type, Category, Stage, Lead (say Prospect)

**Owner**:
A **User** who looks after a **Company** for the **Team**. A Company may have none, one or several, all equal. Being an Owner is not a **Role**: a **Member** or an **Admin** can be one.
_Avoid_: Account manager, Responsible, Assignee

**Archived**:
The state of a **Company**, **Contact person**, **Interaction**, **Follow-up**, **Deal** or **Contract** that has been removed from use but whose data is kept. Archiving a **Company** also archives its **Contact persons**, **Interactions**, **Follow-ups**, **Deals** and **Contracts** that are not yet **Archived**. A **Contact person** is therefore archived either on their own or along with their **Company**.
_Avoid_: Deleted

**Restored**:
The state of an **Archived** **Company**, **Contact person**, **Interaction**, **Follow-up**, **Deal** or **Contract** that has been brought back into use. Restoring a **Company** also restores the **Contact persons**, **Interactions**, **Follow-ups**, **Deals** and **Contracts** archived along with it, but not those archived on their own. A **Contact person** is always restored into an active **Company**.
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

## Deals and Contracts

**Deal**:
An attempt by the **Team** to sell one or more **Products** to exactly one **Company**. It moves through the open **Stages** until it is **won** or **lost**, as a whole; a won Deal covers exactly the Products the Company took. A won or lost Deal is never reopened: trying again is a new Deal. Selling to two Companies at once is two Deals.
_Avoid_: Opportunity, Lead, Sale

**Stage**:
Where an open **Deal** stands, from a list in an order that **Admins** keep in the CRM. A Deal may move to any open Stage, forwards or back. **Won** and **Lost** are not Stages but the two ways a Deal ends.
_Avoid_: Phase, Step, Status

**Product**:
Something the **Team** sells, at a price, from a list that **Admins** keep in the CRM. A **Deal** or **Contract** keeps the price a Product had when it was added; changing the price later changes neither.
_Avoid_: Service, Offering, Item

**Contract**:
An agreement between the **Team** and exactly one **Company**: a sales Contract (the Team sells **Products**, each in a quantity), a supplier Contract (the Team buys **Supplies**) or a partnership Contract (they work together, stating what the partnership is about and what it accomplishes). Winning a **Deal** makes a sales Contract for its Products; every other Contract is entered by hand. A sales or supplier Contract is either **ongoing**, running until it **ends** when its last Product or Supply is removed, or **one-time**, a single purchase that counts as running for a period after it that **Admins** set. A partnership Contract runs until a **User** ends it. Every Contract has the day it started and, once ended, the day it ended; one won from a Deal starts on the day the Deal was won unless the User winning it gives another day.
_Avoid_: Agreement, Subscription, Order, Purchase

**Supply**:
Something the **Team** buys, from a list that **Owners** and **Admins** add to as they enter Contracts and that Admins tidy, so that what was bought can be compared across **Suppliers**. A Supply may be known by several names, which all mean the same Supply. A supplier **Contract** lists the Supplies it covers, each in a quantity and at the price agreed with that Supplier, which changes when the Supplier changes it. Never something the Team sells: that is a **Product**.
_Avoid_: Purchase, Item, Material

**Discount**:
What is taken off the total of a **Deal** or of a sales or supplier **Contract**, as a percentage or an amount, so that the total never drops below zero. A percentage stays a percentage when the total changes; an amount stays the same amount. Winning a Deal carries its Discount to the Contract. Prices themselves never change to give one.
_Avoid_: Rebate, Reduction, Price change

## History

**History**:
The record of every change made to a **Company**, **Contact person**, **Interaction**, **Follow-up**, **Deal** or **Contract**: who made it, when, and what changed. A change to a Company's **Relationships** names the Deal or Contract that caused it, and is made by the CRM itself when only time caused it. Logging an Interaction is not a change to its Company, so it does not appear in the Company's History. Nobody can change or remove an entry once it is written.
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
