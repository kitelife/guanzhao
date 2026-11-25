package app

import "errors"

func errUnknownProvider(id string) error {
	return errors.New("未知 ContextProvider: " + id)
}
