package sanitize

import (
	// Picks filler text, the same on every run. Nothing secret depends on it.
	"math/rand/v2" // nosemgrep: go.lang.security.audit.crypto.math_random.math-random-used
	"strings"
)

var firstNames = strings.Fields(`Alma Bruno Celia Dario Edith Felix Greta Hugo Ines Jonas Karla Leon Mira Nils Olive
	Pablo Quinn Rosa Silas Thea Ursula Victor Wanda Xavier Yara Zeno Agnes Boris Clara Dmitri Elsa Fabian Gloria Henrik
	Iris Joel Kira Lorenz Maren Nadia`)

var lastNames = strings.Fields(`Ashgrove Birchwood Coppersmith Dunmore Elderberry Fernsby Goldfinch Hawthorne Ivybridge
	Juniper Kestrel Larkspur Marigold Nightingale Oakhurst Pemberton Quillfeather Rosewater Silverton Thistledown
	Underwood Vanterpool Whitlock Yarrow Zimmerly Applewhite Brambleton Cloverfield Driftwood Everhart Foxworth
	Greenleaf Hollyoak Inglewood Jessamine Kingfisher Lavender Meadowlark Northcott Orchard`)

var sentences = strings.Split(`Walked the long loop today and kept a loose leash for most of it.
Took treats gently and sat when asked.
A little nervous at the gate, but settled after a few minutes.
Practiced hand targets and short stays in the yard.
Barked at the delivery truck, then came back when called.
Loves the blue rope toy and brings it back most of the time.
Needed a break halfway, so we rested in the shade.
Ate the whole breakfast and drank plenty of water.
Did well passing another dog at a distance.
Still pulls toward squirrels, so keep a good hold on the leash.
Enjoyed a brushing and leaned in for more.
The harness goes on easier when you use a treat.
Quiet in the kennel and happy to see visitors.
Worked on loading into the crate, two calm tries out of three.
Please keep sessions short and end on something easy.
Played in the pen for ten minutes and then napped.
Curious about new sounds, but recovers quickly.
Give a slow blink and let the cat come to you.
Used the scratching post and climbed to the top shelf.
Check the water bowl before you leave.
Calm on the way back and went straight to the bed.
Sniffed every bush along the fence.
Wait for four paws on the floor before you open the door.
A good session overall, with steady progress since last week.`, "\n")

// fakeText returns made-up text of about length characters, the same for the
// same seed.
func fakeText(seed int64, length int) string {
	if length <= 0 {
		return ""
	}
	random := rand.New(rand.NewPCG(uint64(seed), 1)) // #nosec G404 G115 -- filler text, not a secret
	var b strings.Builder
	for b.Len() <= length {
		b.WriteString(sentences[random.IntN(len(sentences))])
		if random.IntN(6) == 0 {
			b.WriteString("\n\n")
		} else {
			b.WriteByte(' ')
		}
	}
	text := b.String()[:length] // The sentences are ASCII
	if cut := strings.LastIndexAny(text, " \n"); cut >= length-length/10 {
		text = text[:cut]
	}
	return strings.TrimSpace(text)
}

// fakePerson returns the name for the user with this id, which is not the name
// of anyone real.
func fakePerson(id int64, real *personal) (first, last string) {
	n := int64(len(lastNames))
	for try := id; ; try++ {
		first, last = firstNames[try%int64(len(firstNames))], lastNames[(try*7+try/n)%n]
		if !real.in(first + " " + last) {
			return first, last
		}
	}
}
