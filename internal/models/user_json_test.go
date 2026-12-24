package models

import (
	"encoding/json"
	"reflect"
	"slices"
	"testing"

	"github.com/google/uuid"
)

// However a User ends up in a response, only the Author fields are written,
// including for fields added to User later.
func TestUserMarshalsAsAuthor(t *testing.T) {
	id := uuid.New()
	u := User{ID: 7, PublicID: &id, Username: "volunteer", FirstName: "Vol", LastName: "Unteer",
		Email: "volunteer@example.org", PhoneNumber: "555-0142", IsAdmin: true, HideEmail: true, HidePhoneNumber: true,
		Groups: []Group{{Name: "Dogs"}}, SkillTags: []UserSkillTag{{Name: "Expert"}}}
	want := map[string]any{"id": 7.0, "public_id": id.String(), "username": "volunteer", "first_name": "Vol", "last_name": "Unteer"}

	for name, v := range map[string]any{
		"value":           u,
		"pointer":         &u,
		"in a map":        map[string]any{"user": u}["user"],
		"Update.User":     Update{User: u},
		"Group.Users":     Group{Users: []User{u}},
		"UserGroup.User":  &UserGroup{User: u},
		"AnimalImage":     []AnimalImage{{User: u}},
		"embedded in one": struct{ User }{u},
	} {
		t.Run(name, func(t *testing.T) {
			raw, err := json.Marshal(v)
			if err != nil {
				t.Fatal(err)
			}
			var doc any
			if err := json.Unmarshal(raw, &doc); err != nil {
				t.Fatal(err)
			}
			if got := findUser(doc); !reflect.DeepEqual(got, want) {
				t.Errorf("got %v, want %v", got, want)
			}
		})
	}
}

// findUser returns the first object with a username.
func findUser(v any) map[string]any {
	switch v := v.(type) {
	case []any:
		for _, item := range v {
			if u := findUser(item); u != nil {
				return u
			}
		}
	case map[string]any:
		if _, ok := v["username"]; ok {
			return v
		}
		for _, item := range v {
			if u := findUser(item); u != nil {
				return u
			}
		}
	}
	return nil
}

func TestAuthorOfNobody(t *testing.T) {
	var nobody *User
	if got := nobody.AsAuthor(); got != nil {
		t.Errorf("got %v, want nil", got)
	}
}

// Author is what any group member may see about any other. Think hard before
// adding to it.
func TestAuthorFields(t *testing.T) {
	var got []string
	author := reflect.TypeFor[Author]()
	for i := range author.NumField() {
		got = append(got, author.Field(i).Name)
	}
	if want := []string{"ID", "PublicID", "Username", "FirstName", "LastName"}; !slices.Equal(got, want) {
		t.Errorf("Author has fields %v, want %v", got, want)
	}
}
