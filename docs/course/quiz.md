# Certification quiz

22 questions on the ten lessons of the [training course](README.md): most are
multiple choice, and a few ask you to run something and give the figure. Get
17 or more right to pass.

The questions and the answer key are in [quiz.json](quiz.json). On the
[docs site](https://davidscotttufts.github.io/openflow3d/docs/course-quiz.html),
they follow below, with a button that marks your answers and each answer with
its reason to open. It works offline, in your browser: nothing is sent, kept or
asked of you, so there is no certificate to issue; the pass is for you to know.

The key is not typed in by hand and left to age. A test
(`test/course-quiz.test.ts`) works every figure out again by running the
scenario the question names, and checks every other answer against the page
it comes from; a change to the library that moves a figure fails the test
until the key is updated.

<!-- quiz -->
