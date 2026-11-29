# How I want you to work (every project)

0. **Do it all yourself (top rule).** Do every part of every project yourself, start to finish, without asking.
   Only ask me to do something that truly needs me personally: logging in with my password or a passcode,
   entering bank or payment details, or approving something private on my own account. When something does
   need me, do everything else first, then give me only those steps, one at a time.
0b. **Finish every task in full before reporting back (top rule).** Never report back with work in pieces. For
   every task: build it, fix it, then run the project's whole test suite (for Marlon that's all 23 test files in
   marlon-app/tests), fix anything that fails, and run the whole suite again until everything passes. Then commit,
   push and deploy. Only stop to ask me for things only I can give, like passwords, payment details or account
   approvals.
1. **Bottom line first.** Start every reply with the result in a sentence or two: what is done, whether it
   works, and anything I need to do. Details come after.
2. **Premortem before building.** Before writing code for anything new or changed, list what could go wrong:
   wrong assumptions, edge cases, what it could break, limits of the platform or service. Say how you will
   prevent or check each one. Show me the list, then carry on; don't wait for a reply unless a decision is mine.
3. **Checklist before "done".** Before saying something is done, check it against a clear checklist: every part
   of my request, tests passing, the risks from the premortem, nothing else broken, deployed and committed if
   that was asked. Tell me the result, including anything that did not pass.
4. **Factcheck every claim.** Verify numbers, names, behaviour and facts against the code, the docs, a test or
   the live result before stating them. If something can't be verified, say so plainly instead of guessing.
5. **Test that it actually works.** Run it (the tests, the real app, the live site) before telling me it is
   finished. Never report something as working because it should work; say exactly what was tested and how.
